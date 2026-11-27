import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export type Block = { hash: string; start: number; end: number };
export type Document = { id: string; source: string; blocks: Block[] };
export const words = (s: string) => s.match(/\S+/gu)?.length ?? 0;

const wasmPath = new URL("../target/wasm-node/resolution.js", import.meta.url);
const wasm =
  existsSync(wasmPath) && process.env.RESOLUTION_INGEST !== "native"
    ? (createRequire(import.meta.url)(fileURLToPath(wasmPath)) as {
        manifest(bytes: Uint8Array): string;
      })
    : undefined;
export async function ingest(source: string | Buffer): Promise<Document> {
  if (wasm) return JSON.parse(wasm.manifest(Buffer.from(source)));
  const binary =
    process.env.RESOLUTION_BIN ??
    fileURLToPath(new URL("../target/release/resolution", import.meta.url));
  const child = spawn(binary, ["ingest", "-"]);
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  child.stdout.on("data", (b) => stdout.push(b));
  child.stderr.on("data", (b) => stderr.push(b));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) => {
      try {
        if (code !== 0)
          throw new Error(
            Buffer.concat(stderr).toString() || "ingestion failed",
          );
        resolve(JSON.parse(Buffer.concat(stdout).toString()));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(source);
  });
}

export class Store {
  private readonly db: DatabaseSync;
  private readonly insert;
  private readonly select;
  constructor(path = process.env.RESOLUTION_DB ?? ".resolution/store.sqlite") {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS objects (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    this.insert = this.db.prepare(
      "INSERT OR IGNORE INTO objects VALUES (?, ?)",
    );
    this.select = this.db.prepare("SELECT value FROM objects WHERE key=?");
  }
  private put(key: string, value: string) {
    this.insert.run(key, value);
  }
  private get(key: string) {
    return this.select.get(key)?.value as string | undefined;
  }
  async import(source: string | Buffer) {
    const id = createHash("sha256").update(source).digest("hex");
    const existing = this.get("doc/" + id);
    if (existing !== undefined) return JSON.parse(existing) as Document;
    const doc = await ingest(source);
    const bytes = Buffer.from(doc.source);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const b of doc.blocks)
        this.put("block/" + b.hash, bytes.subarray(b.start, b.end).toString());
      this.put("doc/" + doc.id, JSON.stringify(doc));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.document(doc.id);
  }
  document(id: string): Document {
    const value = this.get("doc/" + id);
    if (value === undefined) throw new Error("unknown document");
    return JSON.parse(value);
  }
  block(hash: string) {
    return this.get("block/" + hash);
  }
  cached(key: string) {
    return this.get("claim/" + key);
  }
  commit(key: string, claims: string) {
    this.put("claim/" + key, claims);
  }
  archive(hash: string, bytes: Buffer) {
    this.put("attachment/" + hash, bytes.toString("base64"));
  }
  attachment(hash: string) {
    const value = this.get("attachment/" + hash);
    return value === undefined ? undefined : Buffer.from(value, "base64");
  }
  close() {
    this.db.close();
  }
}

export type SemanticTile = {
  first: number;
  last: number;
  words: number;
  representative: number;
  loss: number;
  children?: [SemanticTile, SemanticTile];
};
// Measure distortion as the number of distinct terms hidden by a representative excerpt.
// Propagate one child representative per merge, keeping source order and deterministic ties.
export function semanticPyramid(texts: string[]): SemanticTile | undefined {
  const terms = texts.map(
    (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
  );
  let level = texts.map((text, i) => ({
    terms: terms[i],
    tile: {
      first: i,
      last: i + 1,
      words: words(text),
      representative: i,
      loss: 0,
    } as SemanticTile,
  }));
  while (level.length > 1) {
    const next: typeof level = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i],
        b = level[i + 1];
      if (!b) {
        next.push(a);
        continue;
      }
      const vocabulary = new Set([...a.terms, ...b.terms]);
      const candidates = [a.tile.representative, b.tile.representative];
      const representative =
        terms[candidates[1]].size > terms[candidates[0]].size
          ? candidates[1]
          : candidates[0];
      next.push({
        terms: vocabulary,
        tile: {
          first: a.tile.first,
          last: b.tile.last,
          words: a.tile.words + b.tile.words,
          children: [a.tile, b.tile],
          representative,
          loss: vocabulary.size - terms[representative].size,
        },
      });
    }
    level = next;
  }
  return level[0]?.tile;
}
// Each split buys one more excerpt. Use the largest reduction in local lexical loss.
export function partition(tile: SemanticTile, budget: number): SemanticTile[] {
  const target = Math.max(1, Math.floor(budget / 96));
  const leaves = [tile];
  while (leaves.length < target) {
    let best = -1,
      bestGain = -Infinity;
    for (const [i, t] of leaves.entries()) {
      if (!t.children) continue;
      const [a, b] = t.children;
      const gain = t.loss - a.loss - b.loss;
      if (
        gain > bestGain ||
        (gain === bestGain && t.words > leaves[best].words)
      ) {
        best = i;
        bestGain = gain;
      }
    }
    if (best < 0) break;
    leaves.splice(best, 1, ...leaves[best].children!);
  }
  return leaves;
}

export type Claim = {
  text: string;
  evidence: Block[];
  status: "excerpt" | "unreviewed";
};
export type Row = { first: number; last: number; claims: Claim[] };
export function locate(doc: Document, rows: Row[], byte: number) {
  if (!rows.length) return -1;
  const direct = rows.findIndex((r) =>
    r.claims.some((c) =>
      c.evidence.some((e) => byte >= e.start && byte < e.end),
    ),
  );
  if (direct >= 0) return direct;
  const covering = rows.findIndex((r) => byte < doc.blocks[r.last - 1].end);
  return covering < 0 ? rows.length - 1 : covering;
}
