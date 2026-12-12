// Runs every case, checks each verdict and exit code, and checks what the tool read.
// usage: node test/run.cjs <fixtures folder> [replay folder holding A/ and B/]
'use strict';                                                     // strict mode
const fs = require('fs');                                         // reads case files and guard logs
const os = require('os');                                         // a temporary folder for the guard logs
const path = require('path');                                     // path arithmetic
const { spawnSync } = require('child_process');                   // runs the tool as a separate process

const TOOL = path.resolve(__dirname, '../bin/stage-check.cjs');   // the check itself
const GUARD = path.resolve(__dirname, 'guard.cjs');               // the read and network guard
const TOOLDIR = path.resolve(__dirname, '..');                    // the tool's own folder (its code and source-map-js)
const fx = path.resolve(process.argv[2]);                         // fixtures folder
const replay = process.argv[3] ? path.resolve(process.argv[3]) : null;  // replay folder, optional

const EXPECT = [                                                  // case folder, error name, verdict, exit code, line that must print
  [fx + '/ok', 'ok', 'PASS', 0, 'PASS. The lookup reached src/app.js:3:11.'],
  [fx + '/wrong-id', 'wrong-id', 'FAIL, stage 1', 1, 'The event selected the map of mid/app.mjs.'],
  [fx + '/empty-mid-map', 'empty-mid-map', 'FAIL, stage 2', 1, 'A separate check found no mappings in mid/app.mjs.map.'],
  [fx + '/final-not-chained', 'final-not-chained', 'FAIL, final map', 1, 'The intermediate maps reach src/app.js:3:11'],
  [fx + '/missing-mid-map', 'missing-mid-map', 'INCONCLUSIVE', 2, 'Missing input: the map of mid/app.mjs (mid/app.mjs.map).'],
  [fx + '/no-debug-id', 'no-debug-id', 'INCONCLUSIVE', 2, 'Missing input: the runtime debug ID the event carried.'],
  [fx + '/missing-folder', 'missing-folder', 'INCONCLUSIVE', 2, 'Note: output folder dist was not found'],
];
if (replay) EXPECT.push(                                          // the four readings of his design note, on the replayed builds
  [replay + '/A', 'Worker error', 'FAIL, stage 1', 1, 'The lookup stopped at dist/index.js:9530:13.'],
  [replay + '/A', 'Server-render error', 'FAIL, stages 1 and 2', 1, 'A separate check found no mappings in .output/server/chunks/build/server.mjs.map.'],
  [replay + '/B', 'Worker error', 'PASS', 1, 'PASS. The lookup reached server/api/error.ts:2:1.'],
  [replay + '/B', 'Server-render error', 'FAIL, stage 2', 1, 'The lookup stopped at .output/server/chunks/build/server.mjs:1:'],
);

let failures = 0;                                                 // count of broken expectations
function bad(msg) { failures++; process.stdout.write(`NOT OK  ${msg}\n`); }  // one failed expectation
function good(msg) { process.stdout.write(`ok      ${msg}\n`); }  // one kept expectation

const runs = new Map();                                           // case folder -> one guarded run
for (const [dir] of EXPECT) {                                     // run each case folder once
  if (runs.has(dir)) continue;                                    // already run
  const log = path.join(os.tmpdir(), `stage-check-guard-${process.pid}-${runs.size}.json`);  // where the guard lists reads
  const text = spawnSync(process.execPath, ['-r', GUARD, TOOL, 'case.json'], { cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, { STAGE_CHECK_GUARD_LOG: log }) });  // the text run
  const json = spawnSync(process.execPath, ['-r', GUARD, TOOL, 'case.json', '--json'], { cwd: dir, encoding: 'utf8', env: Object.assign({}, process.env, { STAGE_CHECK_GUARD_LOG: '' }) });  // the JSON run
  runs.set(dir, { text, json, reads: fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : null });  // keep both
}

for (const [dir, name, verdict, code, line] of EXPECT) {          // check each expectation
  const r = runs.get(dir);                                        // its run
  const label = `${path.basename(dir)} / ${name}`;                // printed name
  if (/GUARD/.test(r.text.stderr + r.json.stderr)) { bad(`${label}: ${r.text.stderr.trim()}`); continue; }  // a guard rule broke
  let parsed = null; try { parsed = JSON.parse(r.json.stdout); } catch (e) { bad(`${label}: --json output did not parse`); continue; }
  const res = parsed.results.find((x) => x.name === name);        // this error's result
  if (!res) { bad(`${label}: no result`); continue; }             // missing
  res.verdict === verdict ? good(`${label}: verdict ${verdict}`) : bad(`${label}: verdict ${res.verdict}, expected ${verdict}`);
  r.text.status === code ? good(`${label}: exit code ${code}`) : bad(`${label}: exit code ${r.text.status}, expected ${code}`);
  r.text.stdout.includes(line) ? good(`${label}: prints "${line}"`) : bad(`${label}: did not print "${line}"`);
}

for (let [dir, r] of runs) {                                    // what each run read
  const label = path.basename(dir);                               // printed name
  dir = fs.realpathSync(dir);                                     // one spelling of the folder, links resolved
  if (!r.reads) { bad(`${label}: no guard log`); continue; }      // the guard must have run
  const c = JSON.parse(fs.readFileSync(path.join(dir, 'case.json'), 'utf8'));  // the case
  const allowed = c.outputs.map((o) => path.resolve(dir, c.root || '.', o) + path.sep);  // its output folders
  const caseFile = path.resolve(dir, 'case.json');                // the case file itself
  const stray = r.reads.map((p) => { const a = path.resolve(dir, p); try { return fs.realpathSync(a); } catch (e) { return a; } }).filter((p) => p !== caseFile && !allowed.some((a) => (p + path.sep).startsWith(a)) && !p.startsWith(TOOLDIR + path.sep));  // reads outside the outputs
  const env = r.reads.filter((p) => /(^|[\\/])\.env/.test(p));    // any .env file touched
  env.length ? bad(`${label}: touched ${env.join(', ')}`) : good(`${label}: no .env file touched (${r.reads.length} reads)`);
  stray.length ? bad(`${label}: read outside its output folders: ${stray.slice(0, 3).join(', ')}`) : good(`${label}: read only the case file and its output folders`);
}

const perm = EXPECT.find(([d]) => d.endsWith('/ok'))[0];         // one case under Node's own permission model
const permOut = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${TOOLDIR}`, `--allow-fs-read=${perm}/case.json`, `--allow-fs-read=${perm}/dist`, `--allow-fs-read=${perm}/mid`, TOOL, 'case.json'], { cwd: perm, encoding: 'utf8' });  // no write, no child process, reads limited
permOut.status === 0 && permOut.stdout.includes('PASS.') ? good('ok under --permission: read limited to the outputs, no write granted') : bad(`ok under --permission: ${permOut.status} ${permOut.stderr.trim().slice(0, 300)}`);

process.stdout.write(failures ? `\n${failures} expectation(s) broken\n` : '\nall expectations kept\n');  // summary
process.exit(failures ? 1 : 0);                                   // exit code for CI
