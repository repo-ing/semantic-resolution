// Capture the upstream encoder's own placement decisions. Only the generated
// trace and short attributed source excerpts are needed by the offline exhibit.
import { transform } from "esbuild";
import { createContext, runInContext } from "node:vm";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const repo = "nayuki/QR-Code-generator",
  rev = "9a217d443937f60cc56c1458c39a211d7f2d3af5",
  path = "typescript-javascript/qrcodegen.ts";
const response = await fetch(
  `https://raw.githubusercontent.com/${repo}/${rev}/${path}`,
);
if (!response.ok) throw Error("Cannot read pinned encoder");
const source = await response.text();
const trace = { bytes: [], bits: [], blocks: [] };
function instrument(text, needle, extra) {
  if (text.split(needle).length !== 2)
    throw Error("Encoder instrumentation no longer matches");
  return text.replace(needle, extra);
}
let code = instrument(
  source,
  "const ecc: Array<byte> = QrCode.reedSolomonComputeRemainder(dat, rsDiv);",
  "$& trace.blocks.push({data:dat.length,checks:ecc.length});",
);
code = instrument(
  code,
  "result.push(block[i]);",
  "{trace.bytes.push({block:j,value:block[i],check:i>=blocks[j].length-blockEccLen});result.push(block[i]);}",
);
code = instrument(
  code,
  "this.modules[y][x] = getBit(data[i >>> 3], 7 - (i & 7));",
  "$& trace.bits.push(y*this.size+x);",
);
const context = createContext({ trace });
runInContext((await transform(code, { loader: "ts" })).code, context);
const url = "https://www.nayuki.io/page/qr-code-generator-library";
const qr = runInContext(
  `qrcodegen.QrCode.encodeText(${JSON.stringify(url)},qrcodegen.QrCode.Ecc.HIGH)`,
  context,
);
const rows = Array.from({ length: qr.size }, (_, y) =>
  Array.from({ length: qr.size }, (_, x) => +qr.getModule(x, y)).join(""),
);
const lines = source.split("\n");
const ranges = [
  [200, 205],
  [387, 395],
  [609, 617],
];
const excerpts = ranges.map(([start, end]) => ({
  start,
  end,
  lines: lines
    .slice(start - 1, end)
    .map((s) => s.replace(/^\t\t/, "").replaceAll("\t", "  ").trimEnd()),
}));
const data = {
  repo,
  rev,
  path,
  url,
  size: qr.size,
  mask: qr.mask,
  version: qr.version,
  rows,
  ...trace,
  excerpts,
  sha256: createHash("sha256").update(source).digest("hex"),
};
await writeFile(
  new URL("../docs/zoom/trace.json", import.meta.url),
  JSON.stringify(data) + "\n",
);
