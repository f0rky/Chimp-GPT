# HTML parser bundle and qualification

The app uses a synchronous HTML5 fragment parser, not an HTML sanitizer or renderer. The bundled code is built from the pinned, unmodified upstream parse5 and its entities dependency with esbuild's browser platform and CommonJS output targeting Node 20.18. Node 20.18.1 cannot `require()` the upstream ESM package, and the upstream entities package declares Node >=20.19. This bundle does not import Node-specific entities entry points at runtime. Build and audit the source lock on Node 22; run the **resulting bundle** on the app's supported Node versions. Both upstream licenses are shipped alongside the generated file.

```mermaid
flowchart TD
    A[Maintainer updates pinned parser source lock] --> B[Node 22 installs locked packages without lifecycle scripts]
    B --> C[Audit full and production source graphs]
    C -->|Pass| D[Rebuild browser-platform CommonJS artifact]
    C -->|Failure| H[Block PR and investigate]
    D --> E[Compare tracked bytes and upstream licenses]
    E -->|Mismatch| H
    E -->|Match| F[Run app tests on supported Node versions]
    F --> G[Compare old and new output and timing offline]
    G --> I[PR evidence and independent review; no deploy]
```

- Build: from the repo root on Node 22, run `npm --prefix tools/html-parser ci --ignore-scripts` then `npm --prefix tools/html-parser run build`. Refresh the adjacent license copies from the installed `parse5/LICENSE` and `entities/LICENSE` if upstream changes them. Commit the lock, output and any license changes together, never hand-edit the bundle.
- Verify: the Security Audit workflow still audits the app and also audits the separate source lock in full and production modes, checks license bytes and requires a byte-identical rebuild. A clean app audit alone does not audit vendored code. The artifact is not compiled by production installs and no build dependency is needed in production.
- Benchmark: use two clean worktrees with their own installed dependencies and dummy offline test config. Run `node tools/html-parser/benchmark.cjs --selftest`, then run `node --require ./tests/helpers/offlineEnvironment.js tools/html-parser/benchmark.cjs BASELINE CANDIDATE` in a no-egress namespace from the candidate root. The harness calls the real exported functions with synthetic input, checks equal output on each fixture before timing and reports milliseconds per operation across seven interleaved rounds after warm-up. An output mismatch stops the comparison. Set `DOTENV_CONFIG_QUIET=true` for JSON-only stdout. To compare peak RSS and event-loop delay, use `benchmark.cjs --bursts WORKTREE` with the same preload and isolation, once per worktree in separate processes: each run queues 24 bursts of four synthetic page parses on the same event loop. Peak RSS includes process startup and is not per-request memory. No live fetch, mutation, merge or deployment is involved.
