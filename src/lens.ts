import type { Block, Claim, Row } from "./document.js";

export const wordCount = (s: string) => s.match(/\S+/gu)?.length ?? 0;
const functional = new Set(
  "a an the it is was were for as of and or but by be at that then to from with in on which this these those have has he she they them their our its we are of may can".split(
    " ",
  ),
);
const terms = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (t) => !functional.has(t),
    ),
  );
export function analyze(texts: string[], blocks: Block[] = []) {
  const bags = texts.map(terms),
    df = new Map<string, number>();
  for (const bag of bags)
    for (const term of bag) df.set(term, (df.get(term) ?? 0) + 1);
  return texts.map((text, i) => {
    const bag = bags[i],
      length = wordCount(text);
    let shared = 0;
    for (const term of bag) shared += Math.log2(df.get(term) ?? 1);
    const split =
      blocks[i] &&
      (blocks[i - 1]?.end === blocks[i].start ||
        blocks[i + 1]?.start === blocks[i].end);
    const dependent =
      /^(?:first(?:ly)?|second(?:ly)?|last(?:ly)?),?\s+that\b/iu.test(text);
    const complete =
      !split &&
      !dependent &&
      !(
        i > 0 &&
        /^\p{Ll}/u.test(text) &&
        !/[.!?。！？][”"')\]]*$/u.test(texts[i - 1])
      ) &&
      /[.!?。！？][”"')\]]*$/u.test(text);
    const score =
      shared / Math.max(1, bag.size) ** 0.75 +
      (complete ? 1 : -5) +
      (/\d/u.test(text) ? 1.5 : 0) +
      1 / (1 + i);
    return { text, length, complete, score };
  });
}
export type Passage = ReturnType<typeof analyze>[number];
export function rank(passages: Passage[], first: number, last: number) {
  return Array.from({ length: last - first }, (_, i) => first + i).sort(
    (a, b) => passages[b].score - passages[a].score || a - b,
  );
}

// Fill spare space with complete original sentences, each tied to its own occurrence.
export function compose(
  passages: Passage[],
  blocks: Block[],
  order: number[],
  budget: number,
  initial: Claim[] = [],
): Claim[] {
  const claims = [...initial],
    used = new Set(claims.flatMap((c) => c.evidence.map((b) => b.start)));
  const seen = new Set(claims.map((c) => c.text));
  // An isolated backward reference is a poor stand-alone excerpt.
  const selectable = (i: number) =>
    passages[i].complete &&
    (!/^(?:by (?:this|that|these|those)|this (?:granted|being)|in (?:this|that) case|the (?:former|latter)\b)/iu.test(
      passages[i].text,
    ) ||
      (i > 0 && used.has(blocks[i - 1].start)));
  let remaining = budget - claims.reduce((n, c) => n + wordCount(c.text), 0);
  // Once generation finishes, pack whole evidence sentences into the unused word budget.
  // The bounded 0/1 knapsack favors fuller readings, breaking ties by lexical relevance.
  if (initial.length && remaining > 0 && remaining <= 256) {
    const candidates = order.filter(
      (i) =>
        selectable(i) &&
        passages[i].length > 0 &&
        passages[i].length <= remaining &&
        !used.has(blocks[i].start) &&
        !seen.has(passages[i].text),
    );
    const packed = new Map<number, { score: number; ids: number[] }>([
      [0, { score: 0, ids: [] }],
    ]);
    const considered = new Set<string>();
    for (const i of candidates.slice(0, 64)) {
      const p = passages[i];
      if (considered.has(p.text)) continue;
      considered.add(p.text);
      for (const [spent, state] of [...packed]) {
        const next = spent + p.length,
          score = state.score + p.score;
        if (next <= remaining && score > (packed.get(next)?.score ?? -Infinity))
          packed.set(next, { score, ids: [...state.ids, i] });
      }
    }
    order = packed.get(Math.max(...packed.keys()))!.ids;
  }
  for (const i of order) {
    const p = passages[i],
      b = blocks[i];
    if (
      !selectable(i) ||
      p.length > remaining ||
      used.has(b.start) ||
      seen.has(p.text)
    )
      continue;
    claims.push({ text: p.text, evidence: [b], status: "excerpt" });
    remaining -= p.length;
    seen.add(p.text);
    if (!remaining) break;
  }
  if (!claims.length && order.length) {
    const i = order[0],
      p = passages[i];
    const tokens = p.text.match(/\S+\s*/gu) ?? [];
    claims.push({
      text:
        tokens.slice(0, budget).join("").trimEnd() +
        (tokens.length > budget ? "…" : ""),
      evidence: [blocks[i]],
      status: "excerpt",
    });
  }
  return claims.sort((a, b) => a.evidence[0].start - b.evidence[0].start);
}
export function preparePreview(doc: { source: string; blocks: Block[] }) {
  const bytes = new TextEncoder().encode(doc.source),
    decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const passages = analyze(
    doc.blocks.map((b) => decoder.decode(bytes.subarray(b.start, b.end))),
    doc.blocks,
  );
  const order = rank(passages, 0, passages.length);
  return (budget: number): Row[] =>
    passages.length
      ? [
          {
            first: 0,
            last: passages.length,
            claims: compose(passages, doc.blocks, order, budget),
          },
        ]
      : [];
}
