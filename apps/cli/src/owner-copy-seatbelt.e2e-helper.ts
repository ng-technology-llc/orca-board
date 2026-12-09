/**
 * Source text of a Node `--import` preload ("seatbelt") for child processes in the owner-copy guard tests.
 * In every node process it is loaded into, it refuses and records:
 * - listen/connect on the given ports (any host), through net, http and fetch;
 * - file-system reads/writes and SQLite opens under the given directory trees / file prefixes.
 * Metadata calls (stat, lstat, realpath, access, readlink) stay untouched so path checks still work.
 * It makes the tests safe on code without the guard and gives the evidence that nothing was touched.
 */
export interface SeatbeltConfig {
  readonly recordFile: string;
  readonly ports: readonly number[];
  readonly trees: readonly string[];
  readonly filePrefixes: readonly string[];
}

const SINGLE_PATH_FNS = [
  "readFile", "writeFile", "appendFile", "open", "mkdir", "mkdtemp", "rm", "rmdir", "unlink",
  "readdir", "opendir", "truncate", "chmod",
];
const DOUBLE_PATH_FNS = ["rename", "copyFile", "link", "symlink", "cp"];

export function seatbeltSource(config: SeatbeltConfig): string {
  return [
    'import fs from "node:fs";',
    'import net from "node:net";',
    'import { createRequire, syncBuiltinESMExports } from "node:module";',
    'import { resolve, sep } from "node:path";',
    'import { fileURLToPath } from "node:url";',
    `const RECORD = ${JSON.stringify(config.recordFile)};`,
    `const PORTS = new Set(${JSON.stringify(config.ports)});`,
    `const TREES = ${JSON.stringify(config.trees)};`,
    `const FILES = ${JSON.stringify(config.filePrefixes)};`,
    `const SINGLE = ${JSON.stringify(SINGLE_PATH_FNS)};`,
    `const DOUBLE = ${JSON.stringify(DOUBLE_PATH_FNS)};`,
    "const append = fs.appendFileSync;",
    'const note = (line) => { append(RECORD, line + "\\n"); };',
    'note("load " + process.pid + " " + (process.argv[1] ?? ""));',
    "const toPath = (p) => typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString('utf8') : null;",
    "const hit = (p) => { const s = toPath(p); if (s === null) return false; const a = resolve(s);",
    "  return TREES.some((t) => a === t || a.startsWith(t + sep)) || FILES.some((f) => a.startsWith(f)); };",
    "const denial = (what, p) => { note('fs ' + what + ' ' + toPath(p)); return Object.assign(new Error('seatbelt denied ' + what), { code: 'EACCES' }); };",
    "const blockedArg = (args, n) => args.slice(0, n).find((a) => hit(a));",
    "const wrapSync = (obj, name, n) => { const orig = obj[name]; if (typeof orig !== 'function') return;",
    "  obj[name] = function (...args) { const b = blockedArg(args, n); if (b !== undefined) throw denial(name, b); return orig.apply(this, args); }; };",
    "const wrapCallback = (name, n) => { const orig = fs[name]; if (typeof orig !== 'function') return;",
    "  fs[name] = function (...args) { const b = blockedArg(args, n); if (b === undefined) return orig.apply(this, args);",
    "    const err = denial(name, b); const cb = args.findLast((a) => typeof a === 'function'); if (cb !== undefined) process.nextTick(cb, err); else throw err; }; };",
    "const wrapPromise = (name, n) => { const orig = fs.promises[name]; if (typeof orig !== 'function') return;",
    "  fs.promises[name] = function (...args) { const b = blockedArg(args, n); if (b !== undefined) return Promise.reject(denial('promises.' + name, b)); return orig.apply(this, args); }; };",
    "for (const name of SINGLE) { wrapSync(fs, name + 'Sync', 1); wrapCallback(name, 1); wrapPromise(name, 1); }",
    "for (const name of DOUBLE) { wrapSync(fs, name + 'Sync', 2); wrapCallback(name, 2); wrapPromise(name, 2); }",
    "wrapSync(fs, 'createReadStream', 1); wrapSync(fs, 'createWriteStream', 1);",
    "const sqlite = createRequire(import.meta.url)('node:sqlite');",
    "const OrigDb = sqlite.DatabaseSync;",
    "sqlite.DatabaseSync = class extends OrigDb { constructor(p, ...rest) { if (hit(p)) throw denial('sqlite', p); super(p, ...rest); } };",
    "const portOf = (args) => { let a = args[0]; if (Array.isArray(a)) a = a[0]; if (a !== null && typeof a === 'object') return Number(a.port); return Number(a); };",
    "const listen = net.Server.prototype.listen;",
    "net.Server.prototype.listen = function (...args) { const port = portOf(args); if (!PORTS.has(port)) return listen.apply(this, args);",
    "  note('listen ' + port); const e = Object.assign(new Error('seatbelt denied listen'), { code: 'EACCES' }); process.nextTick(() => this.emit('error', e)); return this; };",
    "const connect = net.Socket.prototype.connect;",
    "net.Socket.prototype.connect = function (...args) { const port = portOf(args); if (!PORTS.has(port)) return connect.apply(this, args);",
    "  note('connect ' + port); const e = Object.assign(new Error('seatbelt denied connect'), { code: 'ECONNREFUSED' }); process.nextTick(() => this.destroy(e)); return this; };",
    "syncBuiltinESMExports();",
    "",
  ].join("\n");
}

/** ESM script for `node --input-type=module -e`: exercises the canary directory and port through the seatbelt. */
export function seatbeltSelfTestSource(canaryDir: string, canaryPort: number): string {
  return [
    'import { writeFileSync } from "node:fs";',
    'import { createServer } from "node:net";',
    `const dir = ${JSON.stringify(canaryDir)};`,
    `const port = ${String(canaryPort)};`,
    "const out = [];",
    "try { writeFileSync(dir + '/w', 'x'); out.push('write-ok'); } catch (e) { out.push('write-' + e.code); }",
    "await new Promise((r) => { const s = createServer(); s.once('error', (e) => { out.push('listen-' + e.code); r(); });",
    "  s.listen(port, '127.0.0.1', () => { out.push('listen-ok'); s.close(() => r()); }); });",
    "try { await fetch('http://127.0.0.1:' + port + '/'); out.push('fetch-ok'); } catch (e) { out.push('fetch-' + (e.cause?.code ?? 'error')); }",
    "process.stdout.write(JSON.stringify(out));",
    "",
  ].join("\n");
}
