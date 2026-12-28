# stage-check

A local check, run before a release, that names the build stage which sends a JavaScript error to the wrong source line while every source map is still on disk.

Prototype 0.1.0, Fri Dec 11, 2026. It runs only on your machine and has not been run against Sentry's servers.

This is independent work. It is not made by Sentry and is not endorsed by Sentry.

## What it checks

Stage 1 fails when the runtime debug ID the error event carried selects the map of a different file than the one the event names. Several debug IDs inside one bundle are reported as a clue only, never as a failure.

Stage 2 fails when an intermediate map cannot trace the position back to the expected source. It is checked on its own, starting from the final bundle's own map and following each intermediate map in turn.

If a needed input is missing (the debug ID, a map, an output folder), the stage is marked INCONCLUSIVE and the missing input is named.

## What it never does

It runs locally and sends nothing: no bundles, maps, source code, test events or telemetry.

It changes nothing: source files, build outputs, debug IDs, configuration and release settings stay as they are. It writes no file.

It never opens .env files, keys, tokens, credentials, production events, customer payloads, or any file outside the output folders you name.

The tests enforce all three: a guard records every file the check opens and stops any write or network module, a second run uses Node's permission mode with read access to the outputs only, and both must pass.

## Run it

Node 22 or newer.

```
npm ci
node bin/stage-check.cjs case.json          # report for a person
node bin/stage-check.cjs case.json --json   # the same, as JSON
```

Exit code 0 means every error passed, 1 any failure, 2 inconclusive with no failure, 64 bad input.

## The case file

The test supplies, for each error, the generated file, line, column, the runtime debug ID the event carried, and the expected throw location.

```
{
  "root": ".",
  "outputs": ["dist", ".output/server", "node_modules/.cache/nuxt/.nuxt/dist/server"],
  "errors": [
    { "name": "Worker error", "file": "dist/index.js", "line": 9530, "column": 13,
      "debug_id": "3f2ea5ac-61f4-4254-8d49-a89ef489421a", "expected": "server/api/error.ts:2:1" }
  ]
}
```

Lines and columns count from 1, as in an error event.

## Results on the replayed build

The build is github.com/JPeer264/temp-symbolicator-nuxt-wrangler at commit 717d274 (nuxt 4.4.2, @sentry/nuxt 10.47.0, wrangler 4.79.0, sentry-cli 2.58.5), with one server-render error added in app/app.vue at line 4, column 3. replay/ssr-error-lines.vue holds the lines added at the top of that file; nothing else from that repository is copied here. Run A keeps Nuxt's debug-ID injection on, as shipped; run B turns it off with `sentry.sourcemaps.disable: true`.

| Error | Injection on (run A) | Injection off (run B) |
| --- | --- | --- |
| Worker error, expected server/api/error.ts:2:1 | FAIL, stage 1, stopped at dist/index.js:9530:13 | PASS |
| Server-render error, expected app/app.vue:4:3 | FAIL, stages 1 and 2, stopped at dist/index.js:3731:47 | FAIL, stage 2, stopped at .output/server/chunks/build/server.mjs:1:122986 |

The full reports are replay/output-A.txt and replay/output-B.txt. replay/run.sh rebuilds either run; the stand-in Sentry address goes through the environment, and no .env file is written.

## Tests

```
npm test
```

Seven small two-stage builds made with esbuild cover a pass, a wrong debug ID, an empty intermediate map, a final map that does not chain, a missing intermediate map, a missing debug ID and a missing output folder. With the replay folders built, `node test/run.cjs <fixtures> <folder holding A and B>` adds the four replayed errors.

## Limits

One repository was replayed. Each lookup was made locally with source-map-js, the way Sentry's troubleshooting page describes, not by Sentry's Symbolicator. The check reads the maps a build leaves on disk; it does not read what was uploaded. It was tested on Linux only and has not been run on Windows.

## Who did what

**What the author, Yogesh Ramaswamy, did.** He had the idea that a check run before a release can name the build stage that sends an error to the wrong source line, set the rule for each of the two stages, answered eight design questions, wrote the four expected outputs before the check was built, decided to publish it, and read this page and `docs/ai_use.md` after the publish, on Sat Dec 12, 2026.

**AI use.** Under his direction, Claude (Anthropic) ran the replay builds and wrote the code, the tests, the replay scripts, the result files and the text of this page and of `docs/ai_use.md`.

## License

MIT, see LICENSE.
