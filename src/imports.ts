import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { request as http } from "node:http";
import { posix } from "node:path";
import type { Store } from "./document.js";

const limit = 16 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
async function htmlText(html: string, article: boolean) {
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(html);
  for (const node of document.querySelectorAll(
    "script,style,nav,template,noscript,header,footer",
  ))
    node.remove();
  let body = document.querySelector("article,main") ?? document.body;
  if (article) {
    const { Readability } = await import("@mozilla/readability");
    const candidate = new Readability(
      document.cloneNode(true) as unknown as Document,
    ).parse();
    if (candidate?.content)
      body = parseHTML("<html><body>" + candidate.content + "</body></html>")
        .document.body;
  }
  return (
    (body as HTMLElement)?.innerText ||
    document.documentElement?.textContent ||
    ""
  ).trim();
}

export async function importFile(
  store: Store,
  name: string,
  bytes: Buffer,
  mime = "",
) {
  if (bytes.length > limit) throw Error("Document exceeds 16 MiB");
  const ext = posix.extname(name).toLowerCase(),
    sections: { label: string; text: string }[] = [];
  if (ext === ".pdf" || mime === "application/pdf") {
    const { extractText } = await import("unpdf");
    const { text } = await extractText(Uint8Array.from(bytes), {
      mergePages: false,
    });
    text.forEach((text, i) =>
      sections.push({ label: "Page " + (i + 1), text: text.trim() }),
    );
  } else if (ext === ".epub" || mime === "application/epub+zip") {
    const { unzipSync } = await import("fflate");
    const { DOMParser } = await import("linkedom");
    let expanded = 0;
    const files = unzipSync(bytes, {
      filter: (f) => {
        if (!/\.(xml|opf|html?|xhtml)$/iu.test(f.name)) return false;
        expanded += f.originalSize;
        if (expanded > 32 * 1024 * 1024)
          throw Error("EPUB text exceeds 32 MiB");
        return true;
      },
    });
    function read(path: string) {
      if (!Object.hasOwn(files, path))
        throw Error("Missing EPUB entry " + path);
      return utf8.decode(files[path]);
    }
    function elements(path: string, tag: string) {
      return [
        ...new DOMParser()
          .parseFromString(read(path), "text/xml")
          .querySelectorAll("*"),
      ].filter((n) => n.localName.split(":").pop() === tag);
    }
    const opf = elements("META-INF/container.xml", "rootfile")[0]?.getAttribute(
      "full-path",
    );
    if (!opf) throw Error("Missing EPUB package");
    const items = new Map(
      elements(opf, "item").map((n) => [
        n.getAttribute("id"),
        n.getAttribute("href"),
      ]),
    );
    for (const ref of elements(opf, "itemref")) {
      const href = items.get(ref.getAttribute("idref"));
      if (!href) continue;
      const path = posix.join(
        posix.dirname(opf),
        decodeURIComponent(href.split("#")[0]),
      );
      sections.push({ label: path, text: await htmlText(read(path), false) });
    }
  } else if (
    /\.x?html?$/u.test(ext) ||
    mime === "text/html" ||
    mime === "application/xhtml+xml"
  ) {
    sections.push({
      label: "Article",
      text: await htmlText(utf8.decode(bytes), true),
    });
  } else {
    const typedText = mime.startsWith("text/");
    if (
      ext &&
      ![".md", ".markdown", ".txt", ".csv", ".log", ".json"].includes(ext) &&
      !typedText
    )
      throw Error("Unsupported document format");
    sections.push({ label: "Text", text: utf8.decode(bytes) });
  }
  const parts = sections.filter((s) => s.text.length > 0);
  if (!parts.length) throw Error("No selectable text found in document");
  const doc = await store.import(parts.map((s) => s.text).join("\n\n"));
  let offset = 0;
  const locations = parts.map((s) => {
    const start = offset,
      end = start + Buffer.byteLength(s.text);
    offset = end + 2;
    return { label: s.label, start, end };
  });
  const hash = createHash("sha256").update(bytes).digest("hex");
  store.archive(hash, bytes);
  return { ...doc, attachment: { hash, name, locations } };
}

// Resolve and pin each public destination, including each redirect.
export async function importUrl(store: Store, input: string) {
  const ip = (await import("ipaddr.js")).default;
  let url = new URL(input);
  for (let hop = 0; hop < 5; hop++) {
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error("Expected a public HTTP(S) URL");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = await lookup(host, { all: true });
    if (
      !addresses.length ||
      addresses.some((a) => ip.process(a.address).range() !== "unicast")
    )
      throw Error("Only public web addresses are supported");
    const address = addresses[0],
      get = url.protocol === "https:" ? request : http;
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const req = get(
          url,
          {
            agent: false,
            family: address.family,
            lookup: (_host, _opts, cb) =>
              cb(null, address.address, address.family),
            signal: AbortSignal.timeout(15000),
            headers: {
              accept:
                "text/html,application/pdf,application/epub+zip,text/plain",
            },
          },
          resolve,
        );
        req.on("error", reject);
        req.end();
      },
    );
    if (
      [301, 302, 303, 307, 308].includes(response.statusCode ?? 0) &&
      response.headers.location
    ) {
      response.destroy();
      url = new URL(response.headers.location, url);
      continue;
    }
    if (response.statusCode !== 200) {
      response.destroy();
      throw Error("Source returned HTTP " + response.statusCode);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > limit) throw Error("Document exceeds 16 MiB");
      chunks.push(chunk);
    }
    return importFile(
      store,
      posix.basename(url.pathname) || host,
      Buffer.concat(chunks),
      response.headers["content-type"]?.split(";")[0],
    );
  }
  throw Error("Too many redirects");
}
