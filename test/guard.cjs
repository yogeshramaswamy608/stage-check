// Preloaded by the tests (node -r test/guard.cjs): records every path the check reads and stops any write or network use.
'use strict';                                                     // strict mode
const fs = require('fs');                                         // the module being watched
const Module = require('module');                                 // to stop network modules from loading
const LOG = process.env.STAGE_CHECK_GUARD_LOG;                    // where the test wants the list of reads
const reads = [];                                                 // every path the check read or listed
const realWrite = fs.writeFileSync;                               // kept for the log, written by the test harness only

function stop(what) { throw new Error(`GUARD: the check tried to ${what}`); }  // a broken rule ends the run

for (const name of ['readFileSync', 'readdirSync', 'existsSync', 'statSync', 'lstatSync', 'readFile', 'readdir', 'createReadStream']) {  // read calls
  const orig = fs[name];                                          // the real function
  fs[name] = function (p, ...rest) { reads.push(String(p)); return orig.call(this, p, ...rest); };  // log, then read
}
fs.openSync = ((orig) => function (p, flags, ...rest) {           // open: reading is logged, writing is stopped
  if (flags && !/^r$|^rs$/.test(String(flags))) stop(`open ${p} for writing`);  // any write flag
  reads.push(String(p)); return orig.call(this, p, flags, ...rest);  // a read open
})(fs.openSync);
for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'copyFileSync', 'cpSync', 'symlinkSync', 'truncateSync', 'chmodSync', 'utimesSync', 'createWriteStream', 'writeFile', 'appendFile', 'mkdir', 'rename', 'unlink', 'rm', 'copyFile']) {  // write calls
  fs[name] = () => stop(`call fs.${name}`);                       // never allowed
}
for (const name of Object.keys(fs.promises)) {                    // the promise forms
  if (!/^(readFile|readdir|stat|lstat|access|open)$/.test(name)) fs.promises[name] = () => stop(`call fs.promises.${name}`);  // only reads survive
}
const NET = new Set(['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'child_process', 'worker_threads', 'inspector']);  // modules it must never load
const load = Module._load;                                        // the real loader
Module._load = function (request, ...rest) {                      // every require goes through here
  if (NET.has(String(request).replace(/^node:/, ''))) stop(`load ${request}`);  // network or process spawning
  return load.call(this, request, ...rest);                       // everything else loads as usual
};
globalThis.fetch = () => stop('call fetch');                      // no web requests
globalThis.WebSocket = function () { stop('open a WebSocket'); };  // no sockets either
process.on('exit', () => { if (LOG) realWrite(LOG, JSON.stringify(reads)); });  // hand the list to the test
