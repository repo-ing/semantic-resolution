import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  digest,
  partition,
  semanticPyramid,
  Store,
  words,
  type Document,
  type Row,
} from "./document.js";
import {
  Inference,
  Output,
  configuredProvider,
  providerLayer,
  type Provider,
} from "./provider.js";
export * from "./document.js";
export * from "./provider.js";

import { analyze, rank, compose } from "./lens.js";

function validate(raw: unknown, size: number) {
  const { claims } = Schema.decodeUnknownSync(Output)(raw);
  if (
    !claims.length ||
    claims.some(
      (c) =>
        !c.text.trim() ||
        !c.passages.length ||
        c.passages.some((i) => i < 0 || i >= size),
    )
  ) {
    throw new Error("model returned empty text or invalid evidence");
  }
  return claims;
}
type Claims = ReturnType<typeof validate>;
type Flight = {
  promise: Promise<Claims>;
  controller: AbortController;
  listeners: number;
};

export type Event =
  | {
      type: "preview";
      rows: Row[];
      verbatim: boolean;
      documentId: string;
      source?: string;
    }
  | { type: "tile"; index: number; row: Row; cache: "hit" | "miss" | "shared" }
  | { type: "done" };

export class Engine {
  private flights = new Map<string, Flight>();
  constructor(
    readonly store: Store,
    readonly provider: Provider = configuredProvider(),
  ) {}

  private async load(
    provider: Provider,
    key: string,
    passages: string[],
    budget: number,
    signal: AbortSignal,
    expand = false,
  ) {
    signal.throwIfAborted();
    const saved = this.store.cached(key);
    if (saved)
      return {
        claims: validate(JSON.parse(saved), passages.length),
        cache: "hit" as const,
      };
    let flight = this.flights.get(key);
    const shared = Boolean(flight);
    if (!flight) {
      const controller = new AbortController();
      const promise = Promise.resolve().then(async () => {
        const raw = await provider.generate(
          { passages, budget, expand },
          controller.signal,
        );
        const claims = validate(raw, passages.length);
        controller.signal.throwIfAborted();
        this.store.commit(key, JSON.stringify({ claims }));
        return claims;
      });
      flight = { controller, promise, listeners: 0 };
      this.flights.set(key, flight);
    }
    const current = flight;
    current.listeners++;
    let interrupt!: () => void;
    const cancellation = new Promise<never>((_, reject) => {
      interrupt = () => reject(signal.reason);
      signal.addEventListener("abort", interrupt, { once: true });
    });
    try {
      const claims = await Promise.race([current.promise, cancellation]);
      return {
        claims,
        cache: shared ? ("shared" as const) : ("miss" as const),
      };
    } finally {
      signal.removeEventListener("abort", interrupt);
      if (--current.listeners === 0) {
        current.controller.abort();
        this.flights.delete(key);
      }
    }
  }

  async read(
    input: Pick<Document, "id"> | string,
    budget: number,
    emit: (event: Event) => void,
    signal = new AbortController().signal,
  ) {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(budget) || budget < 1)
      throw new Error("word budget must be a positive integer");
    const doc = this.store.document(
      typeof input === "string" ? input : input.id,
    );
    const bytes = Buffer.from(doc.source);
    const texts = doc.blocks.map((b) =>
      bytes.subarray(b.start, b.end).toString(),
    );
    const passages = analyze(texts, doc.blocks);
    const root = semanticPyramid(texts);
    const verbatim = !root || budget >= root.words;
    const tiles = verbatim
      ? doc.blocks.map((_, i) => ({
          first: i,
          last: i + 1,
          representative: i,
          words: words(texts[i]),
        }))
      : partition(root, budget);
    // Reserve one word per selected tile, then apportion the remainder by cumulative mass.
    let mass = 0,
      distributed = 0;
    const jobs = tiles.map((t) => {
      mass += t.words;
      const cumulative = Math.floor(
        (Math.max(0, budget - tiles.length) * mass) / (root?.words || 1),
      );
      const amount = 1 + cumulative - distributed;
      distributed = cumulative;
      const order = rank(passages, t.first, t.last);
      const row: Row = {
        first: t.first,
        last: t.last,
        claims: verbatim
          ? [
              {
                text: texts[t.first],
                evidence: [doc.blocks[t.first]],
                status: "excerpt",
              },
            ]
          : compose(passages, doc.blocks, order, amount),
      };
      return { row, amount, order };
    });
    emit({
      type: "preview",
      documentId: doc.id,
      rows: jobs.map((j) => j.row),
      verbatim,
      ...(verbatim ? { source: doc.source } : {}),
    });
    if (!verbatim) {
      const self = this;
      const work = Effect.forEach(
        jobs,
        ({ row, amount, order }, index) =>
          Effect.gen(function* () {
            const provider = yield* Inference;
            // Keep the compressed core stable while additional evidence appears at larger budgets.
            const coreBudget = Math.min(18, amount);
            const center = order[0];
            const first = Math.max(
              row.first,
              Math.min(center - 1, row.last - 3),
            );
            const ids = Array.from(
              { length: Math.min(3, row.last - row.first) },
              (_, i) => first + i,
            );
            const evidence = ids.map((i) => texts[i]);
            const key = digest(
              JSON.stringify([
                "resolution-v2",
                provider.identity,
                coreBudget,
                ids.map((i) => doc.blocks[i].hash),
              ]),
            );
            const result = yield* Effect.tryPromise((s) =>
              self.load(provider, key, evidence, coreBudget, s),
            );
            const render = (batch: Claims) => {
              const candidates = batch.map((c) => {
                if (words(c.text) <= amount) return c;
                // Drop a trailing illustrative example only when its introductory phrase is explicit.
                const lead = c.text
                  .split(
                    /(?:,\s+(?:for example|for instance|such as)\b|\s+for (?:solving )?problems (?:like|such as)\b)/iu,
                  )[0]
                  .trim();
                return lead !== c.text && words(lead) >= 5
                  ? { ...c, text: lead.replace(/[,:;]$/u, "") + "." }
                  : c;
              });
              let remaining = amount;
              // Prefer new evidence per word, then restore the model's discourse order.
              const selected = new Set<number>(),
                covered = new Set<number>();
              while (remaining > 0) {
                let best = -1,
                  score = 0;
                candidates.forEach((c, i) => {
                  const cost = words(c.text);
                  if (selected.has(i) || cost > remaining) return;
                  const novelty = new Set(
                    c.passages.filter((p) => !covered.has(p)),
                  ).size;
                  const utility = (novelty + 0.01) / cost;
                  if (utility > score) {
                    score = utility;
                    best = i;
                  }
                });
                if (best < 0) break;
                selected.add(best);
                const c = candidates[best];
                remaining -= words(c.text);
                for (const p of c.passages) covered.add(p);
              }
              const fitted = candidates.filter((claim, i) => {
                if (!selected.has(i)) return false;
                const numbers = (s: string) =>
                  s.match(/[-+]?\d+(?:[.,]\d+)*/gu) ?? [];
                const available = new Set(
                  claim.passages.flatMap((p) => numbers(evidence[p])),
                );
                const reported = new Set(numbers(claim.text));
                const comparative =
                  /\b(more|less|fewer|greater|smaller|higher|lower|increased?|decreased?|doubled?|halved?)\b/iu.test(
                    claim.text,
                  );
                if (comparative && available.size >= 2 && reported.size < 2)
                  return false;
                return [...reported].every((n) => available.has(n));
              });
              return compose(
                passages,
                doc.blocks,
                order,
                amount,
                fitted.map((c) => ({
                  text: c.text,
                  evidence: [...new Set(c.passages)].map(
                    (n) => doc.blocks[ids[n]],
                  ),
                  status: "unreviewed",
                })),
              );
            };
            let claims = render(result.claims);
            let cache = result.cache;
            const length = () =>
              claims.reduce((total, c) => total + words(c.text), 0);
            // A single bounded revision can add a supported detail when the first
            // synopsis leaves most of a small reading empty.
            if (
              jobs.length === 1 &&
              amount >= 12 &&
              amount <= 96 &&
              length() < 0.6 * amount &&
              claims.some((c) => c.status === "unreviewed")
            ) {
              const revised = yield* Effect.tryPromise((s) =>
                self.load(
                  provider,
                  key + "/expand/" + amount,
                  evidence,
                  amount,
                  s,
                  true,
                ),
              ).pipe(Effect.option);
              if (revised._tag === "Some") {
                if (cache === "hit") cache = revised.value.cache;
                const expanded = render(revised.value.claims);
                if (
                  expanded.some((c) => c.status === "unreviewed") &&
                  expanded.reduce((n, c) => n + words(c.text), 0) > length()
                )
                  claims = expanded;
              }
            }
            emit({
              type: "tile",
              index,
              cache,
              row: {
                ...row,
                claims,
              },
            });
          }),
        { concurrency: 2, discard: true },
      );
      await Effect.runPromise(
        Effect.provide(work, providerLayer(this.provider)),
        { signal },
      );
    }
    signal.throwIfAborted();
    emit({ type: "done" });
  }
}
