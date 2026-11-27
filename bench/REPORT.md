# Paired smoke benchmark

Two short documents, two readers, one local model. Both readers served both repeat requests without another model call. Threadcount completed both cold requests faster. A strict reading of the citations found one insufficiently supported claim in each system.

## Conditions

The reference was [Threadcount at 5583f64](https://github.com/manunamz/threadcount/tree/5583f64ae0ca3f426e81b7aa88ab2043687eeb91). Both real HTTP servers received identical text and a target of 20 words. Both used Ollama 0.40.14, Qwen2.5 3B (model ID 357c53fb659c), a 16,384-token context, temperature 0.2, seed 42 and the same gateway-enforced allowance of two calls with up to 256 output tokens each. Threadcount used its native small-model word-count path. Each implementation retained its own prompt, output format and validation. All four cold requests used one call.

The host was an Apple M4 running Node 22.22.3. The model was preloaded, the application caches started empty, and each cold read was immediately repeated. The harness ran Resolution first. This was a single run per document. Model prompt-cache state, fixed order, and background activity can affect timings.

| Reader | Document | Ingest ms | Preview ms | Cold completion ms | Warm completion ms | Server RSS MiB | Anchor lookup µs | Output tokens |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Resolution | Wetland | 4.93 | 6.48 | 2,674 | 3.50 | 96.3 | 0.317 | 80 |
| Threadcount | Wetland | 2.78 | 0.35 | 1,055 | 2.02 | 80.6 | 0.439 | 19 |
| Resolution | Cooling | 63.70 | 3.97 | 1,816 | 3.39 | 96.7 | 0.060 | 72 |
| Threadcount | Cooling | 2.53 | 0.07 | 1,650 | 1.98 | 60.3 | 0.339 | 63 |

Ingestion includes HTTP and persistence. Preview measures time to a consumable preview after ingestion. Threadcount computes its preview in the client, while Resolution streams its preview over local HTTP. Cold completion includes the preview. RSS is a server-process snapshot after the warm read and excludes the shared model process and transient Rust child. Anchor lookup averages 10,000 in-process calls over four source positions. Browser layout, frame times and input-to-paint latency require separate measurement.

## Fidelity and provenance review

I read every displayed claim against both the full fixture and its cited passages. For coverage, the wetland inventory includes the eastern count, western count, flooding exclusion and absence of a reserve-wide estimate. The cooling inventory includes the trial setting, each named pump's wattage and the unmeasured outcomes. A wattage without its pump identity receives no credit for that measurement. Entailment requires every material detail of a displayed claim to follow from its cited passages.

| Reader | Core facts retained | Structurally valid cited claims | Fully supported by cited evidence |
|---|---:|---:|---:|
| Resolution | 4/8 | 4/4 | 3/4 |
| Threadcount | 3/8 | 3/3 | 2/3 |

- **Wetland.** Resolution kept the flooding exclusion and the missing reserve estimate. Threadcount retained the eastern count and its date. Both omitted other observations at this budget.
- **Cooling.** Resolution preserved each pump's wattage. Its second claim added that pump B used the short loop. The cited passage states only that the flow conditions matched. Threadcount retained the trial setting and limitations. Its first sentence included both wattages with no assignment to a particular pump and cited only the introductory passage, which contains neither wattage.

These judgments cover seven claims on eight source passages. The quality review was unblinded. Long-document fidelity, multilingual behavior and production latency distributions remain unmeasured. The data give no basis for a WASM optimization or a general ranking of the systems.

## Reproduce

With Ollama running and the Resolution build installed, run the following from the Resolution package:

```sh
git clone https://github.com/manunamz/threadcount ../threadcount
git -C ../threadcount checkout 5583f64ae0ca3f426e81b7aa88ab2043687eeb91
npm ci --prefix ../threadcount
ollama pull qwen2.5:3b
THREADCOUNT_DIR=../threadcount node bench/run.mjs
```

Use free loopback ports 14381 and 14382. The harness uses a fresh temporary directory for both stores and removes it after the run. The original source passages are in [corpus.json](corpus.json). Raw timings, generated claims, zero-based citations and model usage are in [results.json](results.json).
