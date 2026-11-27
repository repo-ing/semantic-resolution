import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  Engine,
  Store,
  ingest,
  digest,
  locate,
  semanticPyramid,
  partition,
} from "./dist/engine.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const raw = "\uFEFF  Café 🦉.\r\n\r\nRepeat. Repeat.\n終。\n";
const answer = { claims: [{ text: "Claim.", passages: [0] }] };
const fixture = () => new Store(":memory:");

test("original bytes, duplicate occurrences and Unicode boundaries survive storage", async () => {
  const store = fixture(),
    doc = await store.import(Buffer.from(raw));
  assert.equal(doc.id, digest(raw));
  assert.equal(store.document(doc.id).source, raw);
  assert.deepEqual(doc, await ingest(raw));
  for (const block of doc.blocks) {
    const bytes = Buffer.from(raw).subarray(block.start, block.end);
    assert.equal(digest(bytes.toString()), block.hash);
    assert.equal(store.block(block.hash), bytes.toString());
  }
  assert.equal(doc.blocks[1].hash, doc.blocks[2].hash);
  await assert.rejects(ingest(Buffer.from([255])));
  store.close();
});

test("complete generations persist across restart and edited documents rebind local cites", async () => {
  const dir = await mkdtemp(join(tmpdir(), "resolution-test-")),
    path = join(dir, "test.db");
  let store = new Store(path),
    calls = 0;
  const provider = {
    identity: "fixture",
    generate: async () => {
      calls++;
      return answer;
    },
  };
  try {
    for (const prefix of ["", "\r\n"]) {
      const doc = await store.import(prefix + raw),
        events = [];
      await new Engine(store, provider).read(doc, 1, (e) => events.push(e));
      assert.deepEqual(
        events.map((e) => e.type),
        ["preview", "tile", "done"],
      );
      assert.equal(events[1].row.claims[0].status, "unreviewed");
      assert.deepEqual(events[1].row.claims[0].evidence, [doc.blocks[0]]);
      assert.equal(events[1].cache, prefix ? "hit" : "miss");
      assert.equal(locate(doc, [events[1].row], doc.blocks.at(-1).start), 0);
      store.close();
      store = new Store(path);
    }
    assert.equal(calls, 1);
  } finally {
    store.close();
    await rm(dir, { recursive: true });
  }
});

test("interrupting either subscriber leaves the other running; final cancellation never caches partial work", async () => {
  const store = fixture(),
    doc = await store.import(raw);
  let calls = 0,
    aborts = 0;
  const engine = new Engine(store, {
    identity: "slow",
    generate: async (_, signal) => {
      calls++;
      signal.addEventListener(
        "abort",
        () => {
          aborts++;
        },
        { once: true },
      );
      await delay(50, null, { signal });
      return answer;
    },
  });
  const c = new AbortController(),
    first = engine.read(doc, 1, () => {}, c.signal);
  const second = engine.read(doc, 1, () => {});
  await delay(5);
  c.abort();
  await assert.rejects(first);
  await second;
  assert.equal(calls, 1);
  const d = new AbortController(),
    events = [];
  const third = engine.read(doc, 2, (e) => events.push(e), d.signal);
  await delay(5);
  d.abort();
  await assert.rejects(third);
  assert.deepEqual(
    events.map((e) => e.type),
    ["preview"],
  );
  await engine.read(doc, 2, () => {});
  assert.equal(calls, 3);
  assert.ok(aborts);
  store.close();
});

test("reject an entire invalid batch before publishing or caching it", async () => {
  const store = fixture(),
    doc = await store.import(raw);
  let calls = 0;
  const engine = new Engine(store, {
    identity: "retry",
    generate: async () =>
      ++calls === 1
        ? { claims: [...answer.claims, { text: "bad", passages: [-1] }] }
        : answer,
  });
  const events = [];
  await assert.rejects(engine.read(doc, 1, (e) => events.push(e)));
  assert.deepEqual(
    events.map((e) => e.type),
    ["preview"],
  );
  await engine.read(doc, 1, () => {});
  assert.equal(calls, 2);
  store.close();
});

test("hierarchy covers every occurrence once at every tested budget", () => {
  const root = semanticPyramid([
    "a b",
    "a",
    "b c",
    "d e f",
    "f g",
    "h",
    "a c d g",
  ]);
  for (let budget = 1; budget < 300; budget++) {
    const tiles = partition(root, budget);
    assert.deepEqual(
      tiles.flatMap((t) =>
        Array.from({ length: t.last - t.first }, (_, i) => t.first + i),
      ),
      [0, 1, 2, 3, 4, 5, 6],
    );
  }
});

test("native MCP exposes ingestion, original evidence and verbatim reading", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: "target/release/resolution",
      args: ["mcp"],
      env: { ...process.env, RESOLUTION_DB: ":memory:" },
    }),
  );
  try {
    const call = async (name, args) =>
      JSON.parse(
        (await client.callTool({ name, arguments: args })).content[0].text,
      );
    const doc = await call("ingest", { source: raw });
    assert.equal(
      (await call("resolve", { id: doc.id, words: 99 }))[0].verbatim,
      true,
    );
    assert.equal(
      await call("evidence", { hash: doc.blocks[1].hash }),
      "Repeat.",
    );
  } finally {
    await client.close();
  }
});

test("immutable manifest drives reads even if a caller edits its copy", async () => {
  const store = fixture(),
    doc = await store.import(raw);
  doc.source = "edited";
  doc.blocks.splice(0);
  const events = [];
  await new Engine(store).read(doc, 999, (e) => events.push(e));
  assert.equal(events[0].source, raw);
  assert.equal(events[0].documentId, digest(raw));
  assert.equal(events.length, 2);
  store.close();
});

test("word budget holds across out-of-order tiles and oversized claims fall back to excerpts", async () => {
  const store = fixture(),
    doc = await store.import(
      Array.from(
        { length: 24 },
        (_, i) =>
          "Paragraph " +
          i +
          " records a separate observation of the western marsh.",
      ).join("\n"),
    );
  const provider = {
    identity: "oversize",
    generate: async () => ({
      claims: [{ text: "oversized ".repeat(300), passages: [0] }],
    }),
  };
  for (const budget of [1, 32, 64, 96]) {
    let rows;
    await new Engine(store, provider).read(doc, budget, (e) => {
      if (e.type === "preview") rows = e.rows;
      if (e.type === "tile") rows[e.index] = e.row;
    });
    assert.ok(
      rows
        .flatMap((r) => r.claims)
        .reduce((n, c) => n + c.text.trim().split(/\s+/u).length, 0) <= budget,
    );
    assert.ok(rows.every((r) => r.claims.every((c) => c.status === "excerpt")));
  }
  store.close();
});

test("stable compressed core expands at a second resolution without another generation", async () => {
  const store = fixture(),
    doc = await store.import(
      Array.from(
        { length: 12 },
        (_, i) =>
          "Station " +
          i +
          " recorded a different daily pressure reading at noon.",
      ).join("\n"),
    );
  let calls = 0;
  const engine = new Engine(store, {
    identity: "core",
    generate: async () => {
      calls++;
      return {claims:[{text:"The station recorded a daily pressure reading at noon.",passages:[0]}]};
    },
  });
  for (const words of [20, 64]) {
    const events = [];
    await engine.read(doc, words, (e) => events.push(e));
    assert.equal(events[1].cache, words === 20 ? "miss" : "hit");
    assert.ok(events[1].row.claims.every((c) => c.evidence.length));
  }
  assert.equal(calls, 1);
  store.close();
});

test("HTML and spine-ordered EPUB preserve original bytes and locate extracted sections", async () => {
  const { importFile, importUrl } = await import("./dist/imports.js");
  const { zipSync, strToU8 } = await import("fflate");
  const store = fixture(),
    html = Buffer.from(
      "<html><body><article><p>Chapter text.</p></article></body></html>",
    );
  const page = await importFile(store, "chapter.html", html);
  assert.match(page.source, /Chapter text/);
  assert.deepEqual(store.attachment(page.attachment.hash), html);
  const bytes = Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries({
          "META-INF/container.xml":
            '<container><rootfile full-path="book/package.opf"/></container>',
          "book/package.opf":
            '<package><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
          "book/a.xhtml": "<html><body><p>First café.</p></body></html>",
          "book/b.xhtml": "<html><body><p>Second café.</p></body></html>",
        }).map(([key, value]) => [key, strToU8(value)]),
      ),
    ),
  );
  const book = await importFile(store, "book.epub", bytes);
  assert.equal(book.source, "Second café.\n\nFirst café.");
  const [first, second] = book.attachment.locations;
  assert.equal(first.label, "book/b.xhtml");
  assert.equal(
    Buffer.from(book.source).subarray(second.start, second.end).toString(),
    "First café.",
  );
  assert.deepEqual(store.attachment(book.attachment.hash), bytes);
  await assert.rejects(importUrl(store, "http://127.0.0.1/"), /public/);
  store.close();
});

test("PDF importer indexes selectable text and archives the original", async () => {
  const { importFile } = await import("./dist/imports.js"),
    store = fixture();
  const stream =
    "BT /F1 14 Tf 20 100 Td (Mileage was recorded in April.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(pdf.length);
    pdf += i + 1 + " 0 obj\n" + object + "\nendobj\n";
  });
  const xref = pdf.length;
  pdf +=
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF";
  const doc = await importFile(store, "mileage.pdf", Buffer.from(pdf));
  assert.equal(doc.source, "Mileage was recorded in April.");
  assert.equal(doc.attachment.locations[0].label, "Page 1");
  assert.deepEqual(store.attachment(doc.attachment.hash), Buffer.from(pdf));
  store.close();
});

test("prose crosses the byte threshold at a word boundary", async () => {
  const doc = await ingest("Long ".repeat(130) + "sentence.");
  assert.ok(doc.blocks.length > 1);
  const bytes = Buffer.from(doc.source);
  for (const b of doc.blocks.slice(1)) assert.equal(bytes[b.start - 1], 32);
});

test("Anthropic Messages adapter keeps authentication on the server and binds the evidence shown", async () => {
  const { configuredProvider } = await import("./dist/engine.js");
  const before = { ...process.env };
  const previous = globalThis.fetch;
  try {
    Object.assign(process.env, {
      RESOLUTION_PROVIDER: "anthropic",
      RESOLUTION_MODEL: "fixture",
      RESOLUTION_URL: "https://adapter.invalid/messages",
      RESOLUTION_API_KEY: "fixture-secret",
    });
    globalThis.fetch = async (url, options) => {
      assert.equal(url, process.env.RESOLUTION_URL);
      assert.equal(options.headers["x-api-key"], "fixture-secret");
      assert.equal(JSON.parse(options.body).messages[0].role, "user");
      return Response.json({
        content: [{ type: "text", text: "The opening moved to June." }],
      });
    };
    const result = await configuredProvider().generate(
      { budget: 10, passages: ["The opening moved to June."] },
      new AbortController().signal,
    );
    assert.deepEqual(result.claims, [
      { text: "The opening moved to June.", passages: [0] },
    ]);
  } finally {
    globalThis.fetch = previous;
    for (const key of [
      "RESOLUTION_PROVIDER",
      "RESOLUTION_MODEL",
      "RESOLUTION_URL",
      "RESOLUTION_API_KEY",
    ]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

test("an unquantified generated comparison of measurements falls back to identifiable evidence", async () => {
  const store = fixture(),
    doc = await store.import(
      "The north gate recorded 72 cyclists. The south gate recorded 19 cyclists. The audit covered the entire month.",
    );
  const engine = new Engine(store, {
    identity: "comparison",
    generate: async () => ({
      claims: [{ text: "South had more cyclists.", passages: [0, 1] }],
    }),
  });
  const events = [];
  await engine.read(doc, 12, (e) => events.push(e));
  assert.ok(
    events[1].row.claims.every(
      (c) => c.status === "excerpt" && doc.source.includes(c.text),
    ),
  );
  store.close();
});

test("bounded revision fills an undersized view and reuses both results", async () => {
  const store = fixture(),
    doc = await store.import(
      "Engineers took measurements at the testing facility during each morning shift throughout the entire summer and recorded every reading in a journal.",
    );
  const events = [],
    requests = [];
  const engine = new Engine(store, {
    identity: "revision",
    generate: async (req) => {
      requests.push(req);
      return {
        claims: [
          {
            text: req.expand
              ? "Engineers recorded measurements each morning throughout the summer and saved the readings in a journal."
              : "Engineers recorded measurements.",
            passages: [0],
          },
        ],
      };
    },
  });
  await engine.read(doc, 16, (e) => events.push(e));
  await engine.read(doc, 16, (e) => events.push(e));
  assert.deepEqual(
    requests.map((r) => r.expand),
    [false, true],
  );
  assert.equal(events[4].cache, "hit");
  assert.ok(events[1].row.claims[0].text.includes("journal"));
  store.close();
});

test("the exhibit maps each encoded bit to one square and its symbol decodes to the pinned payload", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runInNewContext } = await import("node:vm");
  const fixture = new URL("./docs/zoom/", import.meta.url);
  const qr = JSON.parse(await readFile(new URL("trace.json", fixture), "utf8"));
  assert.equal(new Set(qr.bits).size, qr.bytes.length * 8);
  assert.equal(qr.bits.length, qr.bytes.length * 8);
  assert.ok(qr.bits.every(i => Number.isInteger(i) && i >= 0 && i < qr.size ** 2));
  for (const [i, block] of qr.blocks.entries()) {
    const bytes = qr.bytes.filter(b => b.block === i);
    assert.equal(bytes.filter(b => b.check).length, block.checks);
    assert.equal(bytes.filter(b => !b.check).length, block.data);
  }
  const sandbox = { module: { exports: {} }, exports: {} };
  runInNewContext(await readFile(new URL("vendor/jsQR-1.4.0.min.js", fixture), "utf8"), sandbox);
  const unit = 5, width = (qr.size + 8) * unit;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      if (qr.rows[Math.floor(y / unit) - 4]?.[Math.floor(x / unit) - 4] === "1") {
        const start = (y * width + x) * 4;
        pixels.fill(0, start, start + 3);
      }
    }
  }
  assert.equal(sandbox.module.exports(pixels, width, width)?.data, qr.url);
});
