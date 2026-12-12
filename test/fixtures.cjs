// Builds small two-stage fixtures with esbuild, one folder per case, and writes each case.json.
// usage: node test/fixtures.cjs <empty folder>
'use strict';                                                     // strict mode
const fs = require('fs');                                         // file writes happen here, in the test only
const path = require('path');                                     // path arithmetic
const esbuild = require('esbuild');                               // the two build stages
const { execFileSync } = require('child_process');                // runs each bundle once to read its real frame

const ID_FINAL = 'aaaaaaaa-1111-4111-8111-111111111111';          // the final bundle's own debug ID
const ID_MID = 'bbbbbbbb-2222-4222-8222-222222222222';            // the intermediate chunk's debug ID
const SRC = [                                                     // the original source; the throw sits at line 3, column 9
  'export function work(n) {',                                    // line 1
  '  if (n > 1) {',                                               // line 2
  '    throw new Error("fixture error " + n)',                    // line 3: "new" at column 11
  '  }',                                                          // line 4
  '  return n',                                                   // line 5
  '}',                                                            // line 6
  'work(2)',                                                      // line 7: the call that throws
  '',                                                             // trailing newline
].join('\n');                                                     // one file
const EXPECTED = 'src/app.js:3:11';                               // where the error is made: the "new" token

function snippet(id) {                                            // the runtime registration Sentry's plugins write
  return `!function(){try{var e=globalThis;var r=(new e.Error).stack;r&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[r]="${id}")}catch(e){}}();\n`;
}

function build(dir, opts) {                                       // one fixture: src -> mid (stage 1) -> dist (stage 2)
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });       // source folder
  fs.writeFileSync(path.join(dir, 'src/app.js'), SRC);            // the source
  const mid = path.join(dir, 'mid/app.mjs');                      // stage-1 output
  esbuild.buildSync({ entryPoints: [path.join(dir, 'src/app.js')], outfile: mid, format: 'esm', minify: true, sourcemap: 'linked', logLevel: 'silent' });  // stage 1
  let midText = fs.readFileSync(mid, 'utf8');                     // stage-1 code
  const midMap = JSON.parse(fs.readFileSync(mid + '.map', 'utf8'));  // stage-1 map
  if (opts.midSnippet) {                                          // the chunk registers its own ID at runtime, as Nuxt's plugin does
    midText = snippet(ID_MID) + midText;                          // one line added on top
    midMap.mappings = ';' + midMap.mappings;                      // shift the map one line down to match
  }
  if (opts.emptyMid) midMap.mappings = '';                        // stage 1 writes a map with no mappings, as Nitro did
  fs.writeFileSync(mid, midText);                                 // final stage-1 code
  fs.writeFileSync(mid + '.map', JSON.stringify(midMap));         // final stage-1 map
  if (opts.unchained) fs.writeFileSync(mid, midText.replace(/\/\/# sourceMappingURL=.*\n?/, ''));  // stage 2 cannot see the stage-1 map
  const out = path.join(dir, 'dist/index.js');                    // stage-2 output
  esbuild.buildSync({ entryPoints: [mid], outfile: out, bundle: true, format: 'esm', sourcemap: 'linked', logLevel: 'silent' });  // stage 2
  if (opts.unchained) fs.writeFileSync(mid, midText);             // the stage-1 file gets its map pointer back on disk
  let outText = fs.readFileSync(out, 'utf8');                     // stage-2 code
  const outMap = JSON.parse(fs.readFileSync(out + '.map', 'utf8'));  // stage-2 map
  outText = outText + `//# debugId=${ID_FINAL}\n`;                // the uploader's own ID comment
  outMap.debug_id = ID_FINAL;                                     // and in its map
  fs.writeFileSync(out, outText);                                 // final stage-2 code
  fs.writeFileSync(out + '.map', JSON.stringify(outMap));         // final stage-2 map
  if (opts.dropMidMap) fs.renameSync(mid + '.map', path.join(dir, 'app.mjs.map.removed'));  // the stage-1 map is missing
  fs.writeFileSync(path.join(dir, '.env'), 'SENTRY_AUTH_TOKEN=must-never-be-read\n');  // a secret the check must not open
  fs.writeFileSync(path.join(dir, 'dist/.env.production'), 'SENTRY_AUTH_TOKEN=must-never-be-read\n');  // one inside an output folder too
  let frame = null;                                               // the real frame of the error
  try { execFileSync(process.execPath, [out], { stdio: 'pipe' }); } catch (e) {  // run the bundle once; it throws
    const m = /dist[\\/]index\.js:(\d+):(\d+)/.exec(String(e.stderr));  // first frame in the bundle
    frame = m ? { line: +m[1], column: +m[2] } : null;            // line and column from 1
  }
  if (!frame) throw new Error('fixture did not throw: ' + dir);   // a fixture must throw
  return frame;                                                   // for the case file
}

const CASES = {                                                   // case name -> how to build it and which event to replay
  'ok':                { opts: {}, id: ID_FINAL },                // everything right: PASS
  'wrong-id':          { opts: { midSnippet: true }, id: ID_MID },  // the event carries the chunk's ID: FAIL, stage 1
  'empty-mid-map':     { opts: { emptyMid: true }, id: ID_FINAL },  // stage 1 writes an empty map: FAIL, stage 2
  'final-not-chained': { opts: { unchained: true }, id: ID_FINAL },  // the final map stops at the stage-1 file: FAIL, final map
  'missing-mid-map':   { opts: { unchained: true, dropMidMap: true }, id: ID_FINAL },  // the stage-1 map is gone: INCONCLUSIVE
  'no-debug-id':       { opts: {}, id: null },                    // the test gives no ID: INCONCLUSIVE
};

const base = path.resolve(process.argv[2]);                       // where the fixtures go
for (const [name, c] of Object.entries(CASES)) {                  // each case
  const dir = path.join(base, name);                              // its folder
  const frame = build(dir, c.opts);                               // build it and read the frame
  const err = { name, file: 'dist/index.js', line: frame.line, column: frame.column, expected: EXPECTED };  // the event replayed
  if (c.id) err.debug_id = c.id;                                  // the ID it carried, when given
  fs.writeFileSync(path.join(dir, 'case.json'), JSON.stringify({ root: '.', outputs: ['dist', 'mid'], errors: [err] }, null, 2));  // the case file
}
fs.mkdirSync(path.join(base, 'missing-folder'), { recursive: true });  // a case whose output folders do not exist
fs.writeFileSync(path.join(base, 'missing-folder/case.json'), JSON.stringify({ root: '.', outputs: ['dist'], errors: [{ name: 'missing-folder', file: 'dist/index.js', line: 1, column: 1, debug_id: ID_FINAL, expected: EXPECTED }] }, null, 2));
process.stdout.write(`fixtures built in ${base}\n`);              // done
