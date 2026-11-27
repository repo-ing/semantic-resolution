# Semantic resolution

Read a document at a word budget. Selecting a claim reveals its original evidence. Selecting an original passage locates the corresponding region at the current resolution. The slider keeps that source anchor through preview, generation and a return to the original.

## Run locally

Requires Node 22.16+ with built-in SQLite, npm, Cargo and a Rust toolchain. From this directory:

```sh
npm ci
npm run build
ollama pull qwen2.5:3b
npm start
```

Open http://127.0.0.1:4381 with Ollama running. Paste text, open a public article URL, or choose a PDF with a text layer, EPUB, HTML, Markdown or plain-text file. Imported files retain their original bytes alongside the extracted text. PDF page and EPUB spine labels identify ranges in the extraction manifest. Adjust **Reading length**, click a citation to inspect the evidence, or use the source-position slider. Press 1, 2 or 3 for brief, paragraph and full views, + or − to step the budget, and Escape to cancel. **Save offline reader** downloads a self-contained HTML copy with the original extracted text, completed levels seen in this session and local previews. The exact source and extractive previews work while inference is unavailable. The default store is `.resolution/store.sqlite` relative to the working directory. Override its location with `RESOLUTION_DB`.

### Native CLI and MCP

```sh
target/release/resolution ingest notes.txt
cat notes.txt | target/release/resolution ingest -
target/release/resolution read notes.txt 60
target/release/resolution serve 4381
target/release/resolution mcp
```

Ingestion runs entirely in Rust. The other subcommands launch the built TypeScript runtime. Keep the build checkout available to the native launcher. The read command emits NDJSON and accepts Ctrl-C. The MCP stdio command exposes `ingest`, `resolve` and `evidence`. Configure its absolute executable path in the MCP client and use an absolute database path to share the browser's library.

### Library API and providers

```ts
import { Engine, Store } from "./dist/engine.js"

const store = new Store("library.sqlite")
const document = await store.import("First observation. A second observation.")
const engine = new Engine(store)
const controller = new AbortController()
await engine.read(document.id, 3, event => console.log(event), controller.signal)
store.close()
```

Pass a custom `Provider` as the second engine argument. Its identity distinguishes model, parameters and prompt revisions in the cache. The built-in Ollama adapter defaults to the local chat endpoint. Remote OpenAI-compatible servers must implement chat completions. Set `RESOLUTION_PROVIDER=openai-compatible`, `RESOLUTION_URL` to the full chat completions endpoint, `RESOLUTION_MODEL` and optionally `RESOLUTION_API_KEY`. Set `RESOLUTION_MODEL_REVISION` when changing weights behind a mutable alias. A selected provider receives the sampled passages. Only the server reads the credential. Select `RESOLUTION_PROVIDER=anthropic` with a model ID and API key to use the Messages API. Select `claude-cli` with a model ID and a signed-in Claude CLI to use its noninteractive text mode.

## Representation and execution

- The Rust library hashes the exact input bytes and segments valid UTF-8 at line breaks, sentence punctuation followed by whitespace, and a bounded scalar-safe cut. Each occurrence has a SHA-256 content identity and a half-open byte interval. Repeated passages share storage but keep separate locations. Blank space and line endings survive in the original.
- SQLite transactions insert the manifest and blocks together. Reads resolve an ID against stored bytes. A dyadic tree combines neighboring spans. Each node retains its source interval, children, representative leaf and lexical distortion, measured as distinct terms absent from that leaf. A greedy cut spends extra excerpts on splits that reduce this loss. The slider supplies an integer word budget. Word limits and discrete evidence make the displayed text piecewise constant.
- Extractive rows arrive first. Two scoped Effect workers generate tiles concurrently through an injected service and layer. Each model batch passes an Effect schema and bounds checks before publication. The stream carries complete cited claims. Each tile takes up to three adjacent source passages near its highest-ranked passage and generates a short cited core. Residual budget is allocated to distinct whole source sentences. A bounded knapsack chooses a combination that fits, with lexical relevance breaking ties. An oversized claim that cannot fit gives way to an excerpt. Citation coverage and lexical loss are inexpensive proxies for information retained.
- Tile cache keys include the ordered input hashes, compressed-core word allocation, provider identity and algorithm version. The cached result uses tile-local citation numbers. Reuse after an edit rebinds those numbers to the new document's byte offsets. The hierarchy is rebuilt on each read. Multiple display budgets can use the same short core and different amounts of original evidence. A coarse view can miss important evidence outside its selected passages. The browser computes an immediate local preview and remembers up to 32 completed levels.
- Concurrent requests on one engine share inference for identical keys. Cancellation detaches one reader. Losing the last subscriber aborts the provider request. A completed, validated tile can survive cancellation of a larger view. Failed batches and partial responses never enter the cache. Independent processes share completed cache entries and can duplicate in-flight work.
- The reader stores its anchor as a source byte offset. An omitted passage maps to the covering tile until it becomes visible again. The renderer matches repeated words in order within an evidence occurrence and interpolates between their positions. Readers who prefer reduced motion get an immediate replacement.
- A generated claim is marked **unreviewed**. A valid pointer establishes where the reader can check a statement. Whether those bytes support the whole claim is assessed separately in the benchmark.

The browser and CLI can import files. MCP accepts text. All three use the same store and generation path. Block offsets in extracted formats refer to the text representation. The import response includes its relationship to the archived file.

### Optional in-process Rust ingestion

Profiling identified native child-process startup as a significant cost on short documents. To use the same Rust library inside the server process:

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.121 --locked
npm run build:wasm
```

Restart the server to pick up the build. `RESOLUTION_INGEST=native` selects the subprocess for an A/B comparison. Missing WASM artifacts automatically select the native binary.

## Validation

Run `npm test` for source preservation, Unicode, repeated passages, cache reuse after edits and restart, interruption, rejection of invalid citations, budget enforcement, hierarchy coverage and a real MCP client session. See [the paired benchmark](bench/REPORT.md) for measurements and reproduction instructions.

The [functional comparison and expanded benchmark](bench/COMPARISON.md) cover both readers on four documents at matched model and generation settings.

The [updated comparison](bench/V2.md) includes both engine orders, fresh-document checks and known limits.
