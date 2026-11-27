# Resolution and Threadcount compared

## Functionality

| Task | Threadcount | Resolution |
|---|---|---|
| Open a source | Paste text, open an article URL or upload a file. Parsers handle PDF, EPUB, HTML and Markdown structure. Includes a static browser demo and document shelf. | Paste UTF-8 text in the browser, ingest a text file or stdin in the native CLI, or import through the library or MCP. |
| Change detail | Sentence, paragraph and full-source presets plus a word-count gauge. Keyboard, pinch and wheel controls, a minimap and hover previews. | Integer word budget and separate reading and evidence panes. A binary hierarchy chooses source regions to represent at each budget. |
| Preserve evidence | Hashes normalized document blocks. Sentences cite numbered passages. The full reading level displays extracted text. | Hashes original bytes and each block separately. Citations carry exact byte ranges and occurrence identity, including repeated text. The full reading level can reproduce the input bytes. |
| Keep your place | Maintains a source-block anchor and locates the nearest covering sentence. Animates word correspondence on canvas. | Maintains a byte anchor and locates a containing tile when a summary omits the passage. Animates matched words within a cited occurrence. |
| Generate and cancel | Shows an immediate extractive draft. The small-model path can compress an existing longer level. Shares concurrent level requests and cancels when the last reader leaves. | Shows an immediate extractive preview, then streams validated tiles. Concurrent subscribers can cancel independently. Validated completed tiles persist after cancellation. |
| Reuse work | Saves levels and long-source digests with the normalized document. | Keys completed tiles by ordered block hashes, word allocation, provider and algorithm. Edited documents can reuse surviving tiles and attach their citations at new offsets. Rebuilds the hierarchy on each read. |
| Integrate | Web reader, local HTTP server, static/browser mode, Anthropic API or Claude CLI and Ollama for custom word counts. | Browser, native CLI, TypeScript and Rust libraries, MCP stdio server, Ollama and an OpenAI-compatible adapter. Rust handles ingestion and TypeScript handles generation. |
| Check factual support | Validates passage references and some output shape and length constraints. | Validates schema and citation bounds, shows generated claims as unreviewed, and keeps full claims within a hard display budget. Both need a separate entailment review. |

Features above come from the pinned implementations and their tests. Threadcount's 16 Node tests and Resolution's eight integration tests passed. The tests exercise different behavior and their counts should not be compared as coverage scores. [Threadcount source](https://github.com/manunamz/threadcount/tree/5583f64ae0ca3f426e81b7aa88ab2043687eeb91) · [Resolution implementation](../README.md)

**Source identity check.** I ingested the same text once with CRLF and double spacing and once with LF and single spacing. Threadcount assigned both the same normalized ID. Resolution produced two distinct hashes, returned both inputs exactly and found each of two identical sentences at its own byte offset. A whitespace-only edit can therefore identify the same reading material in Threadcount, while Resolution can distinguish the exact evidence version.

## Paired benchmark design

Four documents, six document/target combinations, two passes with reversed engine order. The short fixtures cover wetland counts and cooling pumps at a 20-word target. Two longer inputs come from the pinned Threadcount demo: the geometry discussion from *Relativity* (blocks 2–5), and the Analytical Engine discussion (blocks 12–18). Both received 20- and 64-word targets. Only source text was imported. Previously generated demo summaries were excluded.

Both real HTTP servers shared the local Qwen2.5 3B model, seed 42, temperature 0.2, 16,384-token context, and an allowance of two calls with 256 output tokens per call per request. Each pass started with fresh application stores and a preloaded model. Within a document, 20 preceded 64, and every successful read was repeated immediately. Cold means the requested level was absent from the application cache. Model-side prompt caches persisted. Each reader retained its shipping prompts and validators. Failures count against completion.

Preview measures time until the client can consume a draft, with local HTTP included for Resolution and in-client extraction for Threadcount. Memory is resident server memory after the warm request, excluding Ollama and the short-lived Rust subprocess. Navigation measures the source-anchor lookup function over 10,000 calls. It excludes browser paint and animation. The host was an Apple M4 running Node 22.22.3 and Ollama 0.40.14.

## Measured results

Both readers completed 12/12 cold requests. Every document/target pair produced the same displayed claims and citations in both engine orders. Each warm read succeeded without another model call.

| Across 12 reads per reader | Threadcount | Resolution |
|---|---:|---:|
| Median time to preview | 0.24 ms | 5.32 ms |
| Median time to completed cold read | 2.56 s | 3.50 s |
| Median warm read | 1.75 ms | 4.16 ms |
| Median server RSS snapshot | 82.3 MiB | 69.5 MiB |
| Median source-anchor lookup | 0.192 µs | 0.071 µs |
| Total model calls on cold reads | 12 | 16 |
| Total generated tokens on cold reads | 906 | 1,034 |

| Document | Target words | Threadcount cold seconds / delivered words | Resolution cold seconds / delivered words |
|---|---:|---:|---:|
| Wetland, 44 words | 20 | 1.31 / 11 | 2.49 / 20 |
| Cooling, 45 words | 20 | 1.58 / 20 | 1.88 / 20 |
| Geometry, 649 words | 20 | 3.25 / 20 | 3.16 / 20 |
| Geometry, 649 words | 64 | 2.36 / 67 | 4.07 / 24 |
| Analytical Engine, 1,012 words | 20 | 4.36 / 20 | 3.92 / 14 |
| Analytical Engine, 1,012 words | 64 | 2.79 / 60 | 6.72 / 37 |

Case times are means of the forward and reverse runs. Resolution used two model calls at each 64-word target and one at each 20-word target. Threadcount used one at both sizes. Those extra calls coincided with the widest latency gaps. Matched ceilings allowed the implementations to spend different amounts.

## Reading quality and evidence

The original two-document fact inventory still applies. Across those two 20-word summaries, Resolution kept four of eight core facts and Threadcount kept three. Strict review found full support in the cited passage(s) for three of Resolution's four displayed claims and two of Threadcount's three. Resolution added a short-loop condition to pump B's measurement. Threadcount cited the trial introduction for both wattages. [Fact inventory and scoring method](REPORT.md)

The historical excerpts expose additional failure modes:

- **Geometry, 20 words.** Resolution fell back to a literal excerpt ending in “we are able to associate”. It is traceable but stops before conveying the point. Threadcount completed two sentences. One portrays the students as regarding geometry with disdain. Einstein assigns their disdain to someone who would call a theorem untrue.
- **Geometry, 64 words.** Resolution displayed 24 words, including an unfinished eight-word excerpt. Its generated sentence blurred the distinction between primitive concepts and axioms. Threadcount displayed 67 words and conveyed more of the distinction between formal proof and physical validity. The API returned a single cited unit pointing to the opening paragraph. Other bracketed numbers remained embedded in its prose, so the structured citation missed most of that summary.
- **Analytical Engine, 64 words.** Resolution's 37 words retained autonomous calculation, the distinction between operations and variables, and the role of the mill. All three claims had supporting evidence, although the second linked ten passages. Threadcount's 60 words included more mechanical detail and repeated the transfer-to-the-mill description. Its first unit cited the opening paragraph for a transfer discussed later; its second cited the division passage for details of the disc columns and mill.

These are unblinded checks of the returned text and its structured citations. A hard word limit can leave a reader with half a thought. A fluent, longer response can hide a citation to the wrong paragraph. The cases do not establish performance on books, PDFs or a different model.

## Reproduce

After the [benchmark setup](REPORT.md#reproduce), run these commands in the Resolution package. Each starts both readers and creates fresh temporary stores.

```sh
THREADCOUNT_DIR=../threadcount node bench/run.mjs --extended > forward.json
THREADCOUNT_DIR=../threadcount node bench/run.mjs --extended --reverse > reverse.json
```

The recorded [forward pass](extended-forward.json) and [reverse pass](extended-reverse.json) contain timings, model usage, output words, displayed claims and their passage indices.
