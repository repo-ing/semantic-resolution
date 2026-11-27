import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Engine, Store, type Event } from "./engine.js";

const store = new Store(),
  engine = new Engine(store);
function output(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}
async function mcp() {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { StdioServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/stdio.js"
  );
  const { z } = await import("zod");
  const server = new McpServer({
    name: "semantic-resolution",
    version: "0.1.0",
  });
  server.registerTool(
    "ingest",
    {
      description: "Store UTF-8 source and return its evidence manifest",
      inputSchema: { source: z.string() },
    },
    async ({ source }) => output(await store.import(source)),
  );
  server.registerTool(
    "resolve",
    {
      description: "Resolve a document at a target word count",
      inputSchema: { id: z.string(), words: z.number().int().positive() },
    },
    async ({ id, words }, extra) => {
      const events: Event[] = [];
      await engine.read(id, words, (event) => events.push(event), extra.signal);
      return output(events);
    },
  );
  server.registerTool(
    "evidence",
    {
      description: "Read an original source block by SHA-256",
      inputSchema: { hash: z.string() },
    },
    async ({ hash }) => {
      const text = store.block(hash);
      if (text === undefined) throw new Error("unknown block");
      return output(text);
    },
  );
  await server.connect(new StdioServerTransport());
}

function serve(port: number) {
  const replies = new Map<string, string>();
  let replyBytes = 0;
  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    try {
      const host = "127.0.0.1:" + port;
      if (
        req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== "http://" + host)
      ) {
        res.writeHead(403).end();
        return;
      }
      const path = req.url;
      const assets: Record<string, [string, string]> = {
        "/": ["index.html", "text/html"],
        "/lens.js": ["../dist/lens.js", "text/javascript"],
        "/reader.js": ["reader.js", "text/javascript"],
        "/style.css": ["style.css", "text/css"],
      };
      const asset = assets[path ?? ""];
      if (req.method === "GET" && asset) {
        const file = await readFile(
          new URL("../public/" + asset[0], import.meta.url),
        );
        res
          .writeHead(200, { "content-type": asset[1] + "; charset=utf-8" })
          .end(file);
        return;
      }
      if (
        req.method === "GET" &&
        /^\/original\/[a-f0-9]{64}$/u.test(path ?? "")
      ) {
        const bytes = store.attachment(path!.slice(10));
        if (!bytes) {
          res.writeHead(404).end();
          return;
        }
        res
          .writeHead(200, {
            "content-type": "application/octet-stream",
            "content-disposition": "attachment",
          })
          .end(bytes);
        return;
      }
      if (
        req.method !== "POST" ||
        !["/import", "/read", "/file", "/url", "/document"].includes(path ?? "")
      ) {
        res.writeHead(404).end();
        return;
      }
      if (
        req.headers["content-type"] !==
        (path === "/file" ? "application/octet-stream" : "application/json")
      ) {
        res.writeHead(415).end();
        return;
      }
      const parts: Buffer[] = [];
      let length = 0;
      for await (const part of req) {
        length += part.length;
        if (length > (path === "/file" ? 16 : 4) * 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        parts.push(part);
      }
      if (path === "/file") {
        const { importFile } = await import("./imports.js");
        const file = await importFile(
          store,
          decodeURIComponent(
            String(req.headers["x-file-name"] ?? "document.txt"),
          ),
          Buffer.concat(parts),
        );
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(file));
        return;
      }
      const input = JSON.parse(Buffer.concat(parts).toString());
      if (path === "/url" || path === "/document") {
        const result =
          path === "/url"
            ? await (await import("./imports.js")).importUrl(store, input.url)
            : store.document(input.id);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(result));
        return;
      }
      if (path === "/import") {
        if (typeof input.source !== "string")
          throw new Error("expected source text");
        const doc = await store.import(input.source);
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(doc));
        return;
      }
      const id = input.id;
      res.setHeader("content-type", "application/x-ndjson");
      const key = JSON.stringify([id, input.words]);
      const saved = replies.get(key);
      if (saved !== undefined) {
        res.end(saved);
        return;
      }
      const events: string[] = [];
      let bytes = 0;
      await engine.read(
        id,
        input.words,
        (e) => {
          const line = JSON.stringify(e) + "\n";
          res.write(line);
          bytes += Buffer.byteLength(line);
          if (bytes <= 262144)
            events.push(
              e.type === "tile"
                ? JSON.stringify({ ...e, cache: "hit" }) + "\n"
                : line,
            );
        },
        controller.signal,
      );
      if (bytes <= 262144 && !replies.has(key)) {
        const payload = events.join("");
        replies.set(key, payload);
        replyBytes += Buffer.byteLength(payload);
        while (replyBytes > 2 * 1024 * 1024) {
          const oldest = replies.keys().next().value!;
          replyBytes -= Buffer.byteLength(replies.get(oldest)!);
          replies.delete(oldest);
        }
      }
      res.end();
    } catch (e) {
      if (res.destroyed) return;
      if (!res.headersSent)
        res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", message: String(e) }) + "\n");
    }
  });
  server.listen(port, "127.0.0.1", () =>
    console.error("Reader at http://127.0.0.1:" + port),
  );
}

const [cmd, arg, size] = process.argv.slice(2);
try {
  if (cmd === "serve") serve(Number(arg ?? 4381));
  else if (cmd === "mcp") await mcp();
  else if (cmd === "read" && arg && size) {
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    const doc = await (
      await import("./imports.js")
    ).importFile(store, arg, await readFile(arg));
    await engine.read(
      doc,
      Number(size),
      (e) => process.stdout.write(JSON.stringify(e) + "\n"),
      controller.signal,
    );
  } else throw new Error("run resolution --help for usage");
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
}
