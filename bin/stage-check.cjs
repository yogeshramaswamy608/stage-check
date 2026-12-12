#!/usr/bin/env node
// stage-check: names the build stage that sends a JavaScript error to the wrong source line, before release.
// Design: Yogesh Ramaswamy, Fri Dec 11, 2026. Prototype, run locally only.
// It reads local build outputs only, sends nothing, writes nothing, and never opens .env or credential files.
'use strict';                                                     // strict mode for the whole file

const fs = require('fs');                                         // reads files; this tool never writes one
const path = require('path');                                     // path arithmetic only
const { SourceMapConsumer } = require('source-map-js');           // maps one position through one source map

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';  // a debug ID
const SNIPPET_RE = new RegExp(`_sentryDebugIds\\[[^\\]]*\\]\\s*=\\s*["'](${UUID})["']`, 'g');      // runtime registration
const DEBUGID_COMMENT_RE = new RegExp(`//# debugId=(${UUID})`, 'g');                                // a file's own ID
const MAPURL_RE = /\/\/# sourceMappingURL=(\S+)/g;                // a file's pointer to its own map
const JS_EXT = new Set(['.js', '.mjs', '.cjs']);                  // generated code files it reads
const NEVER_READ = [/^\.env/i, /\.(pem|key|p12|pfx|crt)$/i, /^id_(rsa|ed25519|ecdsa)/i, /^\.npmrc$/i, /^\.netrc$/i, /^\.sentryclirc$/i, /^credentials?(\.|$)/i, /^secrets?(\.|$)/i, /^\.dev\.vars/i];  // secret files by name; a chunk named tokenizer.mjs is still read
const MAX_HOPS = 6;                                               // longest chain of maps it follows

function usage(code) {                                            // prints how to run it, then exits
  process.stderr.write([                                          // one block of help text
    'usage: stage-check <case.json> [--json]',                    // the only form
    '',                                                           // blank line
    'case.json names the project root, the build output folders to read, and for each error',
    'the generated file, line, column, the runtime debug ID the event carried, and the expected location.',
    'Exit codes: 0 every error PASS, 1 any FAIL, 2 INCONCLUSIVE with no FAIL, 64 bad input.',
  ].join('\n') + '\n');                                           // end of help
  process.exit(code);                                             // stop
}

function posix(p) { return p.split(path.sep).join('/'); }        // prints paths the same way on every system

function isNeverRead(name) {                                      // true for files it must not open
  return NEVER_READ.some((re) => re.test(name));                  // .env, keys, tokens and the like
}

function walk(dir, out) {                                         // lists every file under one output folder
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {  // each entry in this folder
    if (isNeverRead(ent.name)) continue;                          // never opens .env or credentials
    const full = path.join(dir, ent.name);                        // absolute path of the entry
    if (ent.isDirectory()) {                                      // a sub-folder
      if (ent.name === 'node_modules') continue;                  // dependencies are not build outputs
      walk(full, out);                                            // go one level down
    } else if (ent.isFile()) out.push(full);                      // a plain file: keep it
  }
  return out;                                                     // all files found
}

function lastMatch(re, text) {                                    // the last match of a global pattern
  let m, last = null;                                             // running match and the last one seen
  re.lastIndex = 0;                                               // start at the top of the text
  while ((m = re.exec(text)) !== null) last = m[1];               // keep the latest capture
  return last;                                                    // null when nothing matched
}

function readMapText(jsFile, url) {                               // loads a map named by sourceMappingURL
  if (url.startsWith('data:')) {                                  // an inline map
    const comma = url.indexOf(',');                               // data URL header ends at the first comma
    const head = url.slice(0, comma), body = url.slice(comma + 1);  // header and payload
    return { text: head.includes('base64') ? Buffer.from(body, 'base64').toString('utf8') : decodeURIComponent(body), file: jsFile + ' (inline map)' };
  }
  const mapFile = path.resolve(path.dirname(jsFile), decodeURIComponent(url.split('?')[0]));  // map beside the file
  return fs.existsSync(mapFile) ? { text: null, file: mapFile } : null;  // null when the named map is missing
}

function scan(root, folders) {                                    // indexes every generated file and map in the outputs
  const js = new Map();                                           // absolute JS path -> facts about it
  const maps = new Map();                                         // absolute map path -> facts about it
  const missing = [];                                             // output folders that do not exist
  for (const f of folders) {                                      // each folder named in the case file
    const dir = path.resolve(root, f);                            // absolute folder path
    if (!fs.existsSync(dir)) { missing.push(f); continue; }       // named but absent: reported, not guessed
    for (const file of walk(dir, [])) {                           // each file in it
      const ext = path.extname(file);                             // its extension
      if (JS_EXT.has(ext)) {                                      // generated code
        const text = fs.readFileSync(file, 'utf8');               // read it once
        const snippets = [];                                      // runtime debug-ID registrations, in order
        SNIPPET_RE.lastIndex = 0;                                 // reset the pattern
        let m; while ((m = SNIPPET_RE.exec(text)) !== null) snippets.push(m[1].toLowerCase());  // collect each one
        const url = lastMatch(MAPURL_RE, text);                   // the file's own map pointer, if any
        js.set(file, {                                            // facts kept for this file
          ownId: (lastMatch(DEBUGID_COMMENT_RE, text) || '').toLowerCase() || null,  // its //# debugId= comment
          snippets,                                               // every runtime registration in it
          mapUrl: url,                                            // what its sourceMappingURL says
        });
      } else if (ext === '.map') {                                // a source map
        let j = null;                                             // parsed JSON
        try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { j = null; }  // a broken map stays null
        maps.set(file, j);                                        // keep it, broken or not
      }
    }
  }
  return { js, maps, missing };                                   // the whole index
}

function ownMapOf(index, jsFile) {                                // the map a generated file points to
  const facts = index.js.get(jsFile);                             // what the scan found in it
  if (!facts) return null;                                        // not a scanned output file
  if (facts.mapUrl) {                                             // it names a map
    const r = readMapText(jsFile, facts.mapUrl);                  // find that map
    if (!r) return { missing: path.resolve(path.dirname(jsFile), facts.mapUrl) };  // named but absent
    if (r.text !== null) { try { return { file: r.file, json: JSON.parse(r.text) }; } catch (e) { return { file: r.file, json: null }; } }
    return { file: r.file, json: index.maps.has(r.file) ? index.maps.get(r.file) : null };  // from the scan
  }
  const beside = jsFile + '.map';                                 // the usual name when no pointer is written
  if (index.maps.has(beside)) return { file: beside, json: index.maps.get(beside) };  // found beside it
  return { missing: beside };                                     // no map at all
}

function mapDebugId(j) {                                          // the debug ID a map carries, if any
  if (!j) return null;                                            // unreadable map
  const v = j.debug_id || j.debugId;                              // both spellings are in use
  return v ? String(v).toLowerCase() : null;                      // normalised
}

function ownersOf(index, id) {                                    // which generated file a debug ID belongs to
  const owners = [];                                              // every file that claims it
  for (const [file, f] of index.js) {                             // each generated file
    if (f.ownId === id) owners.push({ file, how: 'its //# debugId= comment' });  // strongest claim
    else if (!f.ownId && f.snippets.length === 1 && f.snippets[0] === id) owners.push({ file, how: 'its only runtime registration' });  // a chunk with one ID
  }
  for (const [mapFile, j] of index.maps) {                        // each map
    if (mapDebugId(j) !== id) continue;                           // not this ID
    const js = mapFile.replace(/\.map$/, '');                     // the file it describes
    if (!owners.some((o) => o.file === js)) owners.push({ file: js, how: `the debug_id of ${path.basename(mapFile)}` });  // map-only claim
  }
  return owners;                                                  // empty when nobody claims it
}

function resolveSource(mapFile, j, src, index) {                  // absolute path of one map source
  const clean = src.replace(/^file:\/\//, '').replace(/^webpack:\/\/\/?/, '');  // drop common URL prefixes
  const bare = path.resolve(path.dirname(mapFile), clean);         // relative to the map's folder alone
  const root = j && j.sourceRoot && !/^[a-z]+:/i.test(j.sourceRoot) ? path.resolve(path.dirname(mapFile), j.sourceRoot, clean) : null;  // with sourceRoot, as the spec reads
  if (!root) return bare;                                         // no sourceRoot: one answer
  if (index && index.js.has(root)) return root;                   // the spec reading lands on an output file
  if (index && index.js.has(bare)) return bare;                   // the bare reading does
  if (path.basename(path.dirname(mapFile)) === path.normalize(j.sourceRoot)) return bare;  // Wrangler names its own folder as sourceRoot
  return root;                                                    // otherwise follow the spec
}

function mapOne(mapFile, j, line, col, index) {                   // one hop: generated line:col -> original
  if (!j) return { error: `${mapFile} could not be read as JSON` };  // broken map
  if (!j.mappings) return { empty: true };                        // a map with no mappings at all
  const raw = Object.assign({}, j); delete raw.sourceRoot;        // sourceRoot is applied in resolveSource only
  const c = new SourceMapConsumer(raw);                           // parse the mappings
  const p = c.originalPositionFor({ line, column: col - 1 });     // columns: 1-based in events, 0-based in maps
  if (p.source == null) return { none: true };                    // nothing mapped at this position
  return { abs: resolveSource(mapFile, j, p.source, index), line: p.line, col: p.column + 1 };  // the original position
}

function parseLoc(s) {                                            // "path:line:col" -> parts
  const m = /^(.*):(\d+):(\d+)$/.exec(String(s || ''));           // path may itself hold colons
  return m ? { path: posix(m[1]).replace(/^\.\//, ''), line: +m[2], col: +m[3] } : null;  // null when malformed
}

function sameFile(rel, expPath) {                                 // does a resolved source name the expected file
  return rel === expPath || rel.endsWith('/' + expPath);          // exact, or the same path under a prefix
}

function checkError(root, index, e) {                             // runs both stage checks for one error
  const R = (abs) => posix(path.relative(root, abs));             // prints a path relative to the project root
  const out = { name: e.name || 'error', expected: e.expected, stages: {}, missing: [] };  // the result for this error
  const exp = parseLoc(e.expected);                               // the expected throw location
  if (!exp) out.missing.push('the expected location, as path:line:column');  // cannot judge without it
  if (!e.file || !(Number.isInteger(+e.line) && +e.line >= 1) || !(Number.isInteger(+e.column) && +e.column >= 1)) out.missing.push('the generated file, line and column the event recorded (line and column from 1)');  // the frame
  const frameAbs = e.file ? path.resolve(root, e.file) : null;    // absolute frame file
  const frameRel = frameAbs ? R(frameAbs) : null;                 // printed frame file
  const at = frameRel ? `${frameRel}:${e.line}:${e.column}` : null;  // printed frame position
  if (frameAbs && !index.js.has(frameAbs)) out.missing.push(`${frameRel}, the generated file, inside the output folders`);  // not scanned
  if (out.missing.length) {                                       // nothing else can be judged
    out.stages.stage1 = { status: 'INCONCLUSIVE', why: 'inputs missing' };  // both stages wait on the inputs
    out.stages.stage2 = { status: 'INCONCLUSIVE', why: 'inputs missing' };  // same
    out.verdict = 'INCONCLUSIVE';                                 // no guess
    return out;                                                   // done
  }
  const frameFacts = index.js.get(frameAbs);                      // what the scan found in the frame file
  const ids = [...new Set(frameFacts.snippets)];                  // distinct runtime registrations in it
  out.clue = { file: frameRel, registeredIds: ids.length, ownId: frameFacts.ownId };  // a clue only, never a verdict

  // Stage 1: the runtime debug ID must select the map of the file the event names.
  const id = e.debug_id ? String(e.debug_id).toLowerCase() : null;  // the ID the event carried
  let selected = null;                                            // the map Sentry would select
  if (!id) {                                                      // no ID supplied
    out.stages.stage1 = { status: 'INCONCLUSIVE', why: 'missing input: the runtime debug ID the event carried' };
  } else {                                                        // an ID to place
    const owners = ownersOf(index, id);                           // who claims it
    if (owners.length === 0) {                                    // nobody in the outputs
      out.stages.stage1 = { status: 'INCONCLUSIVE', why: `missing input: no file or map in the output folders carries debug ID ${id}` };
    } else if (owners.some((o) => o.file === frameAbs)) {         // the frame file owns it
      const o = owners.find((x) => x.file === frameAbs);          // that claim
      out.stages.stage1 = { status: 'PASS', why: `debug ID ${id} belongs to ${frameRel} (${o.how})` };
      selected = ownMapOf(index, frameAbs);                       // its own map is selected
    } else {                                                      // another file owns it
      const o = owners[0];                                        // the claim found first
      out.stages.stage1 = { status: 'FAIL', why: `debug ID ${id} belongs to ${R(o.file)} (${o.how}), not to ${frameRel}`, selectedFile: R(o.file) };
      selected = index.js.has(o.file) ? ownMapOf(index, o.file) : (index.maps.has(o.file + '.map') ? { file: o.file + '.map', json: index.maps.get(o.file + '.map') } : null);
    }
  }

  // The lookup as Sentry makes it: one hop through the selected map, no chaining.
  if (selected && selected.file) {                                // a map was selected and exists
    const r = mapOne(selected.file, selected.json, +e.line, +e.column, index);  // one hop
    out.lookup = r.abs ? { reached: `${R(r.abs)}:${r.line}:${r.col}`, map: R(selected.file) } : { stoppedAt: at, map: R(selected.file), why: r.empty ? 'the selected map has no mappings' : (r.none ? 'the selected map has no mapping at that position' : r.error) };
  } else {                                                        // nothing to look up with
    out.lookup = { stoppedAt: at, map: null, why: selected && selected.missing ? `the selected map ${R(selected.missing)} is missing` : 'no map selected' };
  }

  // Stage 2: from the final bundle's own map, follow each intermediate map back to the expected source.
  const hops = [];                                                // each map followed, in order
  let cur = { abs: frameAbs, line: +e.line, col: +e.column };     // start at the event's frame
  let s2 = null;                                                  // the stage-2 result once known
  for (let hop = 0; hop < MAX_HOPS && !s2; hop++) {               // walk the chain
    const m = ownMapOf(index, cur.abs);                           // this file's own map
    const here = `${R(cur.abs)}:${cur.line}:${cur.col}`;          // printed position
    if (!m || m.missing) {                                        // no map to follow
      s2 = hop === 0                                              // which file lacks it
        ? { status: 'INCONCLUSIVE', why: `missing input: the final bundle's own map${m && m.missing ? ' ' + R(m.missing) : ''}`, stoppedAt: here }
        : { status: 'INCONCLUSIVE', why: `missing input: the map of ${R(cur.abs)}${m && m.missing ? ' (' + R(m.missing) + ')' : ''}`, stoppedAt: here };
      break;                                                      // stop the walk
    }
    const r = mapOne(m.file, m.json, cur.line, cur.col, index);          // one hop through it
    hops.push({ map: R(m.file), from: here, to: r.abs ? `${R(r.abs)}:${r.line}:${r.col}` : null, mappings: m.json && m.json.mappings ? m.json.mappings.length : 0 });  // record the hop
    if (r.empty) {                                                // the map is empty
      s2 = hop === 0                                              // final map or intermediate map
        ? { status: 'INCONCLUSIVE', why: `the final bundle's own map ${R(m.file)} has no mappings, so no intermediate map can be reached`, stoppedAt: here }
        : { status: 'FAIL', why: `the map ${R(m.file)} has no mappings`, stoppedAt: here, emptyMap: R(m.file) };
    } else if (r.none || r.error) {                               // nothing at this position, or unreadable
      s2 = hop === 0                                              // same split
        ? { status: 'INCONCLUSIVE', why: `the final bundle's own map ${R(m.file)} has no mapping at ${here}`, stoppedAt: here }
        : { status: 'FAIL', why: `the map ${R(m.file)} has no mapping at ${here}`, stoppedAt: here };
    } else if (sameFile(R(r.abs), exp.path)) {                    // it reached the expected file
      const pos = `${R(r.abs)}:${r.line}:${r.col}`;               // where exactly
      s2 = (r.line === exp.line && r.col === exp.col)             // exact match only
        ? { status: 'PASS', why: `the maps reach ${pos}`, reached: pos, viaIntermediate: hop > 0 }
        : { status: 'FAIL', why: `the maps reach ${pos}, not ${exp.path}:${exp.line}:${exp.col}`, stoppedAt: pos };
    } else if (index.js.has(r.abs)) {                             // it reached another output file: follow its map
      cur = { abs: r.abs, line: r.line, col: r.col };             // next hop starts there
    } else {                                                      // it reached a file outside the outputs
      s2 = { status: 'FAIL', why: `the maps reach ${R(r.abs)}:${r.line}:${r.col}, which is neither the expected source nor an output file`, stoppedAt: `${R(r.abs)}:${r.line}:${r.col}` };
    }
  }
  if (!s2) s2 = { status: 'INCONCLUSIVE', why: `more than ${MAX_HOPS} maps in the chain` };  // a loop or a very long chain
  s2.hops = hops;                                                 // keep the trail
  if (s2.status === 'FAIL' && exp) {                              // name any earlier map that still knows the source
    const earlier = [];                                           // maps that list the expected file with mappings
    for (const [mapFile, j] of index.maps) {                      // every scanned map
      if (!j || !Array.isArray(j.sources) || !j.mappings) continue;  // needs sources and mappings
      if (j.sources.some((s) => sameFile(R(resolveSource(mapFile, j, s, index)), exp.path))) earlier.push({ map: R(mapFile), mappings: j.mappings.length });
    }
    if (earlier.length) s2.earlierMaps = earlier;                 // reported, never used to pass
  }
  out.stages.stage2 = s2;                                         // stage 2 done

  // Verdict: a failed stage first, then any missing input, then the lookup itself.
  const failed = ['stage1', 'stage2'].filter((k) => out.stages[k].status === 'FAIL').map((k) => k.slice(-1));  // "1", "2"
  const lookupOk = out.lookup.reached && sameFile(out.lookup.reached.replace(/:\d+:\d+$/, ''), exp.path) && out.lookup.reached.endsWith(`:${exp.line}:${exp.col}`);  // exact location reached
  if (failed.length) out.verdict = failed.length === 1 ? `FAIL, stage ${failed[0]}` : 'FAIL, stages 1 and 2';  // named stages
  else if (lookupOk) out.verdict = 'PASS';                        // right location, no stage failed
  else if (out.stages.stage1.status === 'INCONCLUSIVE' || out.stages.stage2.status === 'INCONCLUSIVE') out.verdict = 'INCONCLUSIVE';  // waits on an input
  else out.verdict = 'FAIL, final map';                           // stages pass but the final map stops short
  return out;                                                     // the full result
}

function sentence(r) {                                            // the one-line reading for a person
  const s1 = r.stages.stage1, s2 = r.stages.stage2, L = r.lookup || {};  // short names; no lookup when inputs are missing
  const where = !r.lookup ? '' : r.verdict === 'PASS' ? `The lookup reached ${L.reached}.` : `The lookup stopped at ${L.reached || L.stoppedAt}.`;  // where Sentry's lookup ends
  if (r.verdict === 'PASS') return `PASS. ${where}`;              // the good case
  if (r.verdict === 'INCONCLUSIVE') return `INCONCLUSIVE. ${(r.missing && r.missing.length ? r.missing.map((m) => 'Missing input: ' + m) : [s1, s2].filter((s) => s.status === 'INCONCLUSIVE').map((s) => cap(s.why))).filter((v, i, a) => a.indexOf(v) === i).join('. ')}.`;
  const parts = [r.verdict + '.'];                                // e.g. "FAIL, stage 1."
  if (s1.status === 'FAIL') parts.push(`The event selected the map of ${s1.selectedFile}.`);  // stage-1 cause
  if (where) parts.push(where);                                   // where it ended
  if (s2.status === 'FAIL') parts.push(s2.emptyMap ? `A separate check found no mappings in ${s2.emptyMap}.` : `A separate check: ${s2.why}.`);  // stage-2 cause
  if (r.verdict === 'FAIL, final map') parts.push(`The intermediate maps reach ${s2.reached}, but the final bundle's map does not.`);
  return parts.join(' ');                                         // one paragraph
}

function cap(t) { return t ? t[0].toUpperCase() + t.slice(1) : t; }  // a capital after each label

function printText(results, notes) {                              // the report a person reads
  const lines = [];                                               // collected lines
  for (const n of notes) lines.push(`Note: ${n}`);                // folder-level notes first
  for (const r of results) {                                      // each error
    lines.push('', r.name, `Expected: ${r.expected}`, sentence(r));  // heading, expected location, reading
    lines.push(`  Stage 1: ${r.stages.stage1.status}. ${cap(r.stages.stage1.why)}.`);  // stage-1 detail
    lines.push(`  Stage 2: ${r.stages.stage2.status}. ${cap(r.stages.stage2.why)}.`);  // stage-2 detail
    for (const h of (r.stages.stage2.hops || [])) lines.push(`    map ${h.map} (${h.mappings} characters of mappings): ${h.from} -> ${h.to || 'no position'}`);  // the trail
    for (const m of (r.stages.stage2.earlierMaps || [])) lines.push(`    an earlier map still lists the expected source: ${m.map} (${m.mappings} characters of mappings)`);
    if (r.clue) lines.push(`  Clue only: ${r.clue.file} registers ${r.clue.registeredIds} debug ID${r.clue.registeredIds === 1 ? '' : 's'} at runtime${r.clue.ownId ? `; its own ID is ${r.clue.ownId}` : ''}.`);
  }
  process.stdout.write(lines.join('\n').replace(/^\n/, '') + '\n');  // print once
}

function main(argv) {                                             // entry point
  const args = argv.slice(2);                                     // drop node and script
  const json = args.includes('--json');                           // machine output wanted
  const files = args.filter((a) => a !== '--json');               // the case file
  if (files.length !== 1 || files[0] === '--help' || files[0] === '-h') usage(files.length === 1 ? 0 : 64);  // help or bad call
  const caseFile = path.resolve(files[0]);                        // absolute case path
  if (isNeverRead(path.basename(caseFile))) { process.stderr.write('stage-check: refuses to read that file\n'); process.exit(64); }  // no .env as input
  let c;                                                          // the parsed case
  try { c = JSON.parse(fs.readFileSync(caseFile, 'utf8')); } catch (e) { process.stderr.write(`stage-check: cannot read ${files[0]}: ${e.message}\n`); process.exit(64); }
  const root = path.resolve(path.dirname(caseFile), c.root || '.');  // project root
  if (!Array.isArray(c.outputs) || !c.outputs.length || !Array.isArray(c.errors) || !c.errors.length) { process.stderr.write('stage-check: the case needs "outputs" and "errors"\n'); process.exit(64); }
  const index = scan(root, c.outputs);                            // read the build outputs once
  const notes = index.missing.map((f) => `output folder ${f} was not found, so evidence from it is missing`);  // absent folders
  const results = c.errors.map((e) => checkError(root, index, e));  // judge each error
  if (json) process.stdout.write(JSON.stringify({ notes, results }, null, 2) + '\n');  // machine form
  else printText(results, notes);                                 // person form
  const v = results.map((r) => r.verdict);                        // every verdict
  process.exit(v.some((x) => x.startsWith('FAIL')) ? 1 : v.some((x) => x === 'INCONCLUSIVE') ? 2 : 0);  // exit code by worst verdict
}

if (require.main === module) main(process.argv);                  // run when called directly
module.exports = { scan, checkError, ownersOf };                  // exported for the tests
