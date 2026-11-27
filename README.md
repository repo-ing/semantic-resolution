# Resolution

**What if you could zoom into an explanation until you reached the source code?**

[**Play GitHub Zoom →**](https://repo-ing.github.io/semantic-resolution/) · [Try the text reader](https://repo-ing.github.io/semantic-resolution/reader.html) · [Run locally](#run-locally) · [Benchmarks](bench/V2.md)

[![A scratched QR code unfolds into four error-correction blocks and the source code that produced them](docs/zoom/zoom.gif)](https://repo-ing.github.io/semantic-resolution/)

**Can you break a QR code?** Drag across the squares. A real decoder tries to read what’s left. Choose **Follow the scratch** to watch those same bits rearrange into blocks. Zoom once more to see which block took the most damage, then open the exact lines that computed its check bytes. **Copy this view** lets someone else replay your damage pattern.

The guided experiment uses [Nayuki’s QR encoder](https://github.com/nayuki/QR-Code-generator) and [jsQR](https://github.com/cozmo/jsQR). Choose **Open repository** to explore another public GitHub project by directory size, file, declaration and source line. These maps use GitHub’s public API and pin shared links to the revision you opened.

Resolution also works with prose. In the [text reader](https://repo-ing.github.io/semantic-resolution/reader.html), switch to **Brief**, select a citation, then expand to **Full source**. The reader keeps your place across levels of detail.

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
