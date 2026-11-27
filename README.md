# Resolution

**Zoom a document from a paragraph to a sentence and back. Click any citation to see the words behind it.**

[**Try the interactive demo →**](https://repo-ing.github.io/semantic-resolution/) · [Run locally](#run-locally) · [Benchmark results](bench/V2.md)

[![Resolution showing a condensed reading beside its original passages](docs/reader.png)](https://repo-ing.github.io/semantic-resolution/)

Try **Brief**, select a § citation, then choose **Full source**. The reader keeps your place even when the shorter reading leaves that passage out. The demo includes a short story and two saved readings. It runs entirely in your browser.

## Run locally

Install Node.js 22.16 or later and Rust with Cargo. For generated summaries, start Ollama and pull the default model.

```sh
git clone https://github.com/repo-ing/semantic-resolution.git
cd semantic-resolution
npm ci
npm run build
ollama pull qwen2.5:3b
npm start
```

Open **http://127.0.0.1:4381**. Paste text, open an article URL, or upload a PDF with selectable text, EPUB, HTML or Markdown file. A [sample story](examples/night-train.txt) is included.

## How it works

1. **Keep the original.** Rust identifies source blocks by content hash and records their exact byte offsets. Uploaded files also keep their original bytes.
2. **Show evidence immediately.** Dragging the slider brings up an extractive preview. A model can then condense nearby passages into a cited sentence. Generated claims are marked *unreviewed* so you can check their meaning against the source.
3. **Reuse the work.** Nearby zoom levels can reuse a generated summary and add original sentences. Save an offline HTML reader to share the document and the levels you opened.

## Use it from your tools

```sh
# Read the sample at a 20-word budget. Output streams as NDJSON.
target/release/resolution read examples/night-train.txt 20

# Start an MCP server over stdio.
target/release/resolution mcp
```

The same engine powers the browser, CLI, TypeScript library and MCP server. The [technical guide](GUIDE.md) covers provider configuration, the Rust library, caching and cancellation.

## How fast is it?

On a four-document benchmark using the same local Qwen2.5 3B model, median time to a previously unopened word count was **0.77 s for Resolution and 2.98 s for Threadcount**. The test included zooming from 20 to 64 words, where Resolution reused work. A separate fresh-document test included a tide log that Threadcount finished faster. [Method, outputs and quality review](bench/V2.md)

Inspired by [Threadcount](https://github.com/manunamz/threadcount), whose reader made the idea of zooming through text tangible.
