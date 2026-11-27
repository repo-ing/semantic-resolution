// Keep only the Effect runtime used by the HTTP entry point in its startup graph.
// Format decoders and the MCP runtime load on demand.
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
const pkg = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url)),
);
await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  external: Object.keys(pkg.dependencies).filter((name) => name !== "effect"),
});
