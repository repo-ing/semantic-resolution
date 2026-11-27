// Runs the real HTTP entry points in isolated processes and counts model calls at one shared gateway.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { preparePreview } from "../dist/lens.js";
import { locate } from "../dist/document.js";

const ref = resolve(process.env.THREADCOUNT_DIR || "../threadcount");
const revision = execFileSync("git", ["-C", ref, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
if (revision !== "5583f64ae0ca3f426e81b7aa88ab2043687eeb91")
  throw Error("benchmark requires pinned Threadcount revision");
const { draftOf } = await import(join(ref, "public/draft.js"));
const { sentenceFor } = await import(join(ref, "public/zoom.js"));
const corpus = JSON.parse(
  await readFile(new URL("./corpus.json", import.meta.url)),
);
const extended = process.argv.includes("--extended");
const reverse = process.argv.includes("--reverse");
if (extended) {
  for (const [id, filename, first, end] of [
    [
      "geometry",
      "relativity-the-special-and-general-theory--012fe979064e.json",
      2,
      6,
    ],
    [
      "engine",
      "sketch-of-the-analytical-engine-with-notes-by-the-translator--33144658ce03.json",
      12,
      19,
    ],
  ]) {
    const demo = JSON.parse(
      await readFile(join(ref, "demo", filename), "utf8"),
    );
    corpus.push({
      id,
      paragraphs: demo.blocks.slice(first, end).map((b) => b.text),
      budgets: [20, 64],
    });
  }
}
if (process.argv.includes("--fresh")) {
  const candle = JSON.parse(
    await readFile(
      join(ref, "demo/the-chemical-history-of-a-candle--bfb9a20a9b17.json"),
    ),
  );
  const library = {
    id: "library-hours",
    budgets: [20],
    paragraphs: [
      "The public library counted 86 visits during its first extended Friday evening in June.",
      "During the second extended evening, staff counted 52 visits and issued seven new library cards.",
      "A bus diversion began that afternoon and continued until Saturday morning.",
      "Staff did not determine whether the diversion changed attendance.",
      "The trial did not include Saturday opening hours. A decision on the autumn schedule was deferred until August.",
    ],
  };
  corpus.splice(
    0,
    corpus.length,
    library,
    {
      id: "tide-log",
      budgets: [20],
      paragraphs: [
        "The harbour office recovered two handwritten tide logs from the old signal hut.",
        "The blue log lists observations made at dawn, while the grey log records the evening readings.",
        "Both clerks used the same brass gauge on the stone pier.",
        "No entries survive for the week after the bell tower was repaired.",
        "The archivist could not determine whether the clerks stopped taking readings or whether a sheet was lost.",
      ],
    },
    {
      id: "candle-wick",
      budgets: [64],
      paragraphs: candle.blocks
        .slice(17, 23)
        .filter((b) => !b.text.includes("[Illustration:"))
        .map((b) => b.text),
    },
  );
}
const model = process.env.RESOLUTION_MODEL || "qwen2.5:3b";
const dir = await mkdtemp(join(tmpdir(), "resolution-bench-"));
const children = [];
let calls = 0,
  tokens = 0;
const proxy = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const b of req) chunks.push(b);
    const body = JSON.parse(Buffer.concat(chunks));
    if (++calls > 2) throw Error("two-call budget exceeded");
    Object.assign(body.options, {
      temperature: 0.2,
      num_ctx: 16384,
      num_predict: 256,
      seed: 42,
    });
    const upstream = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
    const result = await upstream.json();
    tokens += result.eval_count ?? 0;
    res.writeHead(upstream.status).end(JSON.stringify(result));
  } catch (e) {
    res.writeHead(400).end(JSON.stringify({ error: String(e) }));
  }
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const gateway = "http://127.0.0.1:" + proxy.address().port;
const results = [];
const post = (url, data) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  });
try {
  await fetch("http://127.0.0.1:11434/api/generate", {
    method: "POST",
    body: JSON.stringify({ model, stream: false }),
  }).then((r) => r.json());
  const order = [
    ["resolution", 14381],
    ["threadcount", 14382],
  ];
  for (const [side, port] of reverse ? order.reverse() : order) {
    const ours = side === "resolution",
      base = "http://127.0.0.1:" + port;
    const child = spawn(
      process.execPath,
      ours ? ["dist/main.js", "serve", String(port)] : ["src/server.js"],
      {
        cwd: ours ? process.cwd() : ref,
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          ...process.env,
          PORT: String(port),
          THREADCOUNT_DATA: dir,
          THREADCOUNT_ENGINE: "fake",
          THREADCOUNT_SMALL: "ollama:" + model,
          OLLAMA_HOST_URL: gateway,
          RESOLUTION_URL: gateway + "/api/chat",
          RESOLUTION_MODEL: model,
          RESOLUTION_PROVIDER: "ollama",
          RESOLUTION_DB: join(dir, "cache.sqlite"),
        },
      },
    );
    children.push(child);
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error("server startup failed");
      try {
        await fetch(base);
        break;
      } catch {
        await delay(50);
      }
    }
    for (const sample of corpus) {
      const text = sample.paragraphs.join("\n\n");
      const start = performance.now();
      const doc = await (
        await post(
          base + (ours ? "/import" : "/api/docs"),
          ours ? { source: text } : { text },
        )
      ).json();
      const ingestMs = performance.now() - start;
      const prepStart = performance.now();
      const preview = ours ? preparePreview(doc) : (w) => draftOf(doc, w);
      const previewSetupMs = performance.now() - prepStart;
      for (const words of sample.budgets ?? [20]) {
        const path =
          base + (ours ? "/read" : "/api/docs/" + doc.id + "/levels");
        const args = ours ? { id: doc.id, words } : { words };
        calls = 0;
        tokens = 0;
        const previewStart = performance.now();
        preview(words);
        const clientPreviewMs = performance.now() - previewStart;
        const t = performance.now();
        let claims = [],
          previewMs,
          level,
          rows;
        let response;
        try {
          if (ours) {
            response = await post(path, args);
            let buffer = "";
            for await (const chunk of response.body.pipeThrough(
              new TextDecoderStream(),
            )) {
              buffer += chunk;
              let n;
              while ((n = buffer.indexOf("\n")) >= 0) {
                const event = JSON.parse(buffer.slice(0, n));
                buffer = buffer.slice(n + 1);
                if (event.type === "preview") {
                  previewMs = performance.now() - t;
                  rows = event.rows;
                }
                if (event.type === "tile") rows[event.index] = event.row;
                if (event.type === "error") throw Error(event.message);
              }
            }
            claims = rows.flatMap((r) =>
              r.claims.map((c) => ({
                text: c.text,
                kind: c.status,
                passages: c.evidence.map((b) =>
                  doc.blocks.findIndex((x) => x.start === b.start),
                ),
              })),
            );
          } else {
            previewMs = clientPreviewMs;
            const data = await (await post(path, args)).json();
            if (!data.levels) throw Error(JSON.stringify(data));
            level = data.levels["w" + words];
            claims = level.paragraphs
              .flat()
              .map((c) => ({ text: c.text, passages: c.blocks }));
          }
          const coldMs = performance.now() - t,
            coldCalls = calls,
            coldTokens = tokens;
          calls = 0;
          const warm = performance.now();
          const repeat = await post(path, args);
          const payload = await repeat.text();
          if (
            !repeat.ok ||
            (ours
              ? !payload.trimEnd().endsWith('{"type":"done"}')
              : !JSON.parse(payload).levels?.["w" + words])
          )
            throw Error("warm read failed: " + payload.slice(-180));
          const warmMs = performance.now() - warm;
          const navigation = performance.now();
          for (let i = 0; i < 10000; i++) {
            const n = i % doc.blocks.length;
            if (ours) locate(doc, rows, doc.blocks[n].start);
            else sentenceFor(level, n);
          }
          results.push({
            side,
            document: sample.id,
            targetWords: words,
            sourceWords: text.trim().split(/\s+/u).length,
            outputWords: claims.reduce(
              (n, c) => n + c.text.trim().split(/\s+/u).length,
              0,
            ),
            ingestMs,
            previewSetupMs,
            clientPreviewMs,
            previewMs,
            coldMs,
            warmMs,
            coldCalls,
            coldTokens,
            warmCalls: calls,
            navigationUs: (performance.now() - navigation) / 10,
            rssKiB: Number(
              execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)])
                .toString()
                .trim(),
            ),
            claims,
          });
        } catch (error) {
          results.push({
            side,
            document: sample.id,
            targetWords: words,
            error: String(error),
            elapsedMs: performance.now() - t,
            calls,
            tokens,
            previewMs,
          });
        }
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        revision,
        model,
        order: order.map(([side]) => side),
        budget: { calls: 2, predictedTokens: 256, seed: 42 },
        results,
      },
      null,
      2,
    ),
  );
} finally {
  for (const child of children) child.kill();
  proxy.closeAllConnections();
  proxy.close();
  await rm(dir, { recursive: true, force: true });
}
