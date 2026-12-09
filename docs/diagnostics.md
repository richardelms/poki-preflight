# Performance, startup and economics tools

These independent prototypes share preflight’s isolated local browser and fake SDK. They do not measure real ads or Poki hosting.

```sh
pnpm build
node dist/cli.js performance ./game-dist --config poki-preflight.json --runs 3 --seconds 10 > performance.json
node dist/cli.js startup ./game-dist --config poki-preflight.json --runs 3 --slow --cpu 4 > startup.json
node dist/cli.js economics examples/economics/assumptions.json > economics.json
node dist/cli.js crown-load /path/to/crownCity --seconds 30 --rooms 4 --seats 1 > workload.json
```

The load adapter requires an already running disposable local Crown City server. It never starts hosting, touches production, or accepts remote targets. Run sparse and occupied rooms separately. Its raw health samples retain CPU observations when the server exposes them. Received payload GB/hour is a lower bound for billable traffic, not a hosting estimate. Connected player-hours are estimated from one-second health samples using trapezoidal integration. Gaps over three seconds are excluded and observed duration is reported. The monitoring window includes process startup and cleanup; completed rounds are reported separately. Transfer measured values into an assumptions file deliberately; cloud capacity and pricing require independent validation.

`performance` and `startup` emit schemaVersion 1 JSON with tool, createdAt, meta and data.runs. Each run contains bounded raw frames, phase summaries inferred from SDK events, long tasks where supported, visibility transitions, marks, resources and milestones. Percentiles use nearest rank. Hidden intervals are excluded. Frame intervals are scheduling proxies, not GPU-presented frames. Raw evidence can be aligned by milliseconds since navigation; correlation is not attribution.

Use the existing ready steps and optionally `--only "scenario name"`. Cold runs use no-store. With --warm, the server permits HTTP caching and the same session reloads after gameLoadingFinished to measure a warm startup. This only primes resources loaded before that event; it does not simulate a returning user after a full play session. Default three repetitions; retain each rather than selecting the fastest. The renderer is SwiftShader in headless Chrome, not a phone GPU. CPU throttling is an approximation.

Mark actual game boundaries with performance.mark('preflight:menu'), performance.mark('preflight:play'), performance.mark('preflight:playing'). Existing crown: marks are also recognized. Missing or reversed milestones produce null. The optional window.preflightMark helper accepts those three names; direct performance marks also work without the probe.

Resource transferSize may be zero when unavailable. No claim is made that resource timing accounts for all network bytes. Real Chrome CPU traces and physical-device profiling are still needed to attribute a stall. The acceptance suite records three alternating-order baseline/probe pairs on an idle fixture using Chrome TaskDuration. This is a limited overhead observation, not a guarantee for game workloads; do not treat small differences as improvements.

The three site pages accept reports locally, with no upload. Interactive explanatory animations use synthetic timings. Downloadable performance/startup examples are captures of the archived Crown City 1.0.7 release ZIP, with three runs retained. The economics page includes two local workload captures; prices and cloud capacity remain assumptions. Desktop and mobile page acceptance tests capture screenshots and exercise imports. Physical-phone and cloud capacity benchmarks are outside these results.
