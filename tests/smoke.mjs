#!/usr/bin/env node
// BloodBench engine smoke tests. Runs in Node against the compiled wasm and the shared
// scoring module; no browser required. Usage: node tests/smoke.mjs [wasm-path] [--perf]

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  PROTOCOL_VERSION, TESTS, AREAS, scoreResults, buildScoring, resolveScoring,
  safeColor, parseUserAgent,
} from '../web/js/protocol.js';
import { reportCardHtml } from '../web/js/report.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const WASM_ARG = args.find((a) => !a.startsWith('--'));
const WASM_PATH = WASM_ARG ? path.resolve(WASM_ARG) : path.join(ROOT, 'dist', 'bloodbench.wasm');
const WANT_PERF = args.includes('--perf');

const MASK64 = (1n << 64n) - 1n;
const FNV0 = 0xcbf29ce484222325n;
const FNV_P = 0x100000001b3n;
const REJECTED = 0xdeadbeefdeadbeefn;
const JSON_EXPECTED = 0xae22fe37c14a30b3n;
const u64 = (v) => BigInt.asUintN(64, v);
const hex = (v) => `0x${u64(v).toString(16).padStart(16, '0')}`;
const mix = (h, v) => ((h ^ v) * FNV_P) & MASK64;

function fold32(bytes) {
  let h = FNV0;
  for (let i = 0; i < 32; i++) h = mix(h, BigInt(bytes[i]) + BigInt(i));
  return h;
}

function buildNdjson(limit) {
  const LEVELS = ['info', 'warn', 'error', 'debug'];
  const FILLER = ['amber', 'birch', 'cedar', 'dune', 'ember', 'fern', 'gale', 'harbor', 'iris', 'juno'];
  let out = '';
  for (let i = 0; ; i++) {
    const msg = `${FILLER[i % 10]} ${FILLER[(i * 3) % 10]} ${FILLER[(i * 7) % 10]} ${FILLER[(i * 11) % 10]} ${FILLER[(i * 13) % 10]} #${i % 977}`;
    const line = `{"id":${i},"ts":${1765000000 + i},"level":"${LEVELS[i % 4]}","msg":"${msg}","lat":${100 + (i % 4000)}}\n`;
    if (out.length + line.length > limit) break;
    out += line;
  }
  return out;
}

function xorshiftFill(words, seed) {
  let s = seed >>> 0;
  for (let i = 0; i < words.length; i++) {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    words[i] = s;
  }
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`ok   ${name}\n`);
  } catch (err) {
    failures.push({ name, err });
    process.stderr.write(`FAIL ${name}\n     ${String(err && err.message ? err.message : err).split('\n').join('\n     ')}\n`);
  }
}

if (!existsSync(WASM_PATH)) {
  process.stderr.write(`Missing ${WASM_PATH}. Build first with "node scripts/build.mjs".\n`);
  process.exit(1);
}

const wasmBytes = readFileSync(WASM_PATH);

await test('wasm module has zero imports and the expected exports', () => {
  assert.ok(wasmBytes.byteLength > 10_000, 'wasm looks too small');
  const mod = new WebAssembly.Module(wasmBytes);
  assert.equal(WebAssembly.Module.imports(mod).length, 0, 'engine must be freestanding (no host imports)');
  const exportNames = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
  for (const name of [
    'memory', 'blood_alloc', 'blood_free',
    'bb_int', 'bb_mandel', 'bb_simd_fp', 'bb_blake3', 'bb_sha256', 'bb_json',
    'bb_mem_read', 'bb_mem_write', 'bb_mem_copy', 'bb_mem_random',
  ]) {
    assert.ok(exportNames.has(name), `missing export ${name}`);
  }
  assert.ok(wasmBytes.byteLength > 60_000, `unexpectedly small wasm: ${wasmBytes.byteLength}`);
});

const mod = new WebAssembly.Module(wasmBytes);
const instance = new WebAssembly.Instance(mod, {});
const ex = instance.exports;
ex.__wasm_call_ctors();

const alloc = (size) => {
  const p = ex.blood_alloc(size, 64) >>> 0;
  assert.ok(p > 0, `blood_alloc(${size}) failed`);
  return p;
};

await test('compute kernels: integer, mandelbrot, simd are deterministic', () => {
  assert.equal(u64(ex.bb_int(1n, 1000n)), u64(ex.bb_int(1n, 1000n)));
  assert.notEqual(u64(ex.bb_int(1n, 1000n)), u64(ex.bb_int(2n, 1000n)));
  assert.notEqual(u64(ex.bb_int(1n, 1000n)), 0n);

  assert.equal(ex.bb_mandel(65536n), 2714368n, 'full 64x64 mandelbrot tile step count');
  assert.equal(ex.bb_mandel(1024n), ex.bb_mandel(1024n));
  assert.ok(ex.bb_mandel(1024n) > 0n);

  assert.equal(u64(ex.bb_simd_fp(1n, 1000n)), u64(ex.bb_simd_fp(1n, 1000n)));
  assert.notEqual(u64(ex.bb_simd_fp(1n, 1000n)), u64(ex.bb_simd_fp(2n, 1000n)));
  assert.notEqual(u64(ex.bb_simd_fp(1n, 1000n)), 0n);
});

await test('blake3 matches the official empty-input vector', () => {
  const p = alloc(64);
  // BLAKE3("") = af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262
  const digest = Buffer.from('af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262', 'hex');
  const expected = fold32(digest);
  const actual = u64(ex.bb_blake3(p, 0));
  assert.equal(hex(actual), hex(expected));

  // Multi-chunk vector (1025 bytes, pattern 0..250) checks tree hashing and SIMD paths.
  const vec = Buffer.from('d00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444', 'hex');
  const p2 = alloc(2048);
  const input = new Uint8Array(ex.memory.buffer, p2, 1025);
  for (let i = 0; i < input.length; i++) input[i] = i % 251;
  assert.equal(hex(u64(ex.bb_blake3(p2, 1025))), hex(fold32(vec)));
});

await test('sha256 matches node:crypto over pseudo-random data', () => {
  const size = 64 * 1024;
  const p = alloc(size);
  const view = new Uint32Array(ex.memory.buffer, p, size / 4);
  xorshiftFill(view, 0x1234abcd);
  const data = Buffer.from(new Uint8Array(ex.memory.buffer, p, size));
  const digest = createHash('sha256').update(data).digest();
  const actual = u64(ex.bb_sha256(p, size));
  assert.equal(hex(actual), hex(fold32(digest)));
  // Different content must change the digest.
  new Uint8Array(ex.memory.buffer, p, 1)[0] ^= 0xff;
  assert.notEqual(hex(u64(ex.bb_sha256(p, size))), hex(actual));
});

await test('json kernel accepts the 2 MiB NDJSON fixture and rejects bad input', () => {
  const limit = 2 * 1024 * 1024;
  const text = buildNdjson(limit);
  const bytes = new TextEncoder().encode(text);
  assert.equal(bytes.length, 2097107, 'NDJSON fixture length changed (protocol fixture drift)');
  const p = alloc(bytes.length + 64);
  new Uint8Array(ex.memory.buffer, p, bytes.length).set(bytes);

  const checksum = u64(ex.bb_json(p, bytes.length));
  assert.equal(hex(checksum), hex(JSON_EXPECTED));
  assert.equal(u64(ex.bb_json(p, bytes.length)), checksum, 'json checksum must be deterministic');

  const bad = new TextEncoder().encode('{not json\n');
  new Uint8Array(ex.memory.buffer, p, bad.length).set(bad);
  assert.equal(hex(u64(ex.bb_json(p, bad.length))), hex(REJECTED), 'bad JSON must return REJECTED');

  const missing = new TextEncoder().encode('{"id":1,"ts":2}\n');
  new Uint8Array(ex.memory.buffer, p, missing.length).set(missing);
  assert.equal(hex(u64(ex.bb_json(p, missing.length))), hex(REJECTED), 'missing required field must return REJECTED');

  const one = new TextEncoder().encode('{"id":7,"ts":8,"level":"warn","msg":"amber","lat":9}\n');
  new Uint8Array(ex.memory.buffer, p, one.length).set(one);
  const oneHash = u64(ex.bb_json(p, one.length));
  assert.notEqual(hex(oneHash), hex(REJECTED));

  // No trailing newline, CRLF, and trailing whitespace are accepted with the same digest.
  for (const variant of [
    '{"id":7,"ts":8,"level":"warn","msg":"amber","lat":9}',
    '{"id":7,"ts":8,"level":"warn","msg":"amber","lat":9}\r\n',
    '{"id":7,"ts":8,"level":"warn","msg":"amber","lat":9}   \n',
  ]) {
    const bytes = new TextEncoder().encode(variant);
    new Uint8Array(ex.memory.buffer, p, bytes.length).set(bytes);
    assert.equal(hex(u64(ex.bb_json(p, bytes.length))), hex(oneHash), `JSON variant mismatch: ${JSON.stringify(variant)}`);
  }
});

await test('browser fixture generator stays byte-identical to the test fixture', async () => {
  const { buildJsonFixture, FIXTURE } = await import('../web/js/wasm.js');
  const browserText = buildJsonFixture();
  assert.equal(browserText, buildNdjson(2 * 1024 * 1024), 'web/js/wasm.js fixture drifted from tests/smoke.mjs');
  assert.equal(FIXTURE.jsonExpected, JSON_EXPECTED);
  assert.equal(FIXTURE.rejected, REJECTED);
});

await test('memory kernels: write, read, copy and random access', () => {
  const N = 64 * 1024;
  const src = alloc(N);
  const dst = alloc(N);

  // Fill deterministic data, then verify bb_mem_write is deterministic and actually writes.
  const srcWords = new Uint32Array(ex.memory.buffer, src, N / 4);
  xorshiftFill(srcWords, 0x1111);
  new Uint8Array(ex.memory.buffer, src, N).fill(0);
  const w1 = u64(ex.bb_mem_write(src, N, 1n));
  const w2 = u64(ex.bb_mem_write(src, N, 1n));
  assert.equal(hex(w1), hex(w2), 'mem_write must be deterministic');
  const afterWrite = new Uint8Array(ex.memory.buffer, src, N);
  assert.ok(afterWrite.some((b) => b !== 0), 'mem_write did not modify the buffer');

  const r1 = u64(ex.bb_mem_read(src, N));
  const r2 = u64(ex.bb_mem_read(src, N));
  assert.equal(hex(r1), hex(r2), 'mem_read must be deterministic');

  // Copy: restore a random source, zero the destination, verify full equality and checksum.
  xorshiftFill(srcWords, 0x2222);
  new Uint8Array(ex.memory.buffer, dst, N).fill(0);
  const c1 = u64(ex.bb_mem_copy(src, N, dst, N));
  const srcBytes = new Uint8Array(ex.memory.buffer, src, N);
  const dstBytes = new Uint8Array(ex.memory.buffer, dst, N);
  let same = true;
  for (let i = 0; i < N; i++) {
    if (srcBytes[i] !== dstBytes[i]) {
      same = false;
      break;
    }
  }
  assert.ok(same, 'mem_copy did not copy every byte');
  const dv = new DataView(ex.memory.buffer, dst, N);
  const expectedCopy = u64(dv.getBigUint64(0, true) ^ dv.getBigUint64(N - 8, true));
  assert.equal(hex(c1), hex(expectedCopy), 'mem_copy checksum mismatch');

  // Random access: deterministic, seed sensitive, and iters rounds down to a multiple of 4.
  const a = u64(ex.bb_mem_random(src, N, 7n, 1024n));
  assert.equal(hex(a), hex(u64(ex.bb_mem_random(src, N, 7n, 1024n))));
  assert.equal(hex(a), hex(u64(ex.bb_mem_random(src, N, 7n, 1027n))), 'iters must round down to multiple of 4');
  assert.notEqual(hex(a), hex(u64(ex.bb_mem_random(src, N, 7n, 1028n))));
  assert.notEqual(hex(a), hex(u64(ex.bb_mem_random(src, N, 9n, 1024n))));

  // Invalid sizes and destinations are rejected instead of trapping or aliasing.
  const unaligned = alloc(128);
  assert.equal(hex(u64(ex.bb_mem_read(unaligned, 100))), hex(REJECTED), 'unaligned mem_read');
  assert.equal(hex(u64(ex.bb_mem_write(unaligned, 100, 1n))), hex(REJECTED), 'unaligned mem_write');
  assert.equal(hex(u64(ex.bb_mem_copy(src, N, dst, 64))), hex(REJECTED), 'short mem_copy destination');
  assert.equal(hex(u64(ex.bb_mem_random(unaligned, 100, 1n, 4n))), hex(REJECTED), 'non-power-of-two mem_random');
  const tiny = alloc(8);
  assert.equal(hex(u64(ex.bb_mem_random(tiny, 4, 1n, 4n))), hex(REJECTED), 'tiny mem_random');
});

await test('scoring: reference values score 1000, snapshots are stable', () => {
  assert.ok(Math.abs(AREAS.reduce((s, a) => s + a.weight, 0) - 1) < 1e-9, 'area weights must sum to 1');
  assert.equal(new Set(TESTS.map((t) => t.key)).size, TESTS.length, 'test keys must be unique');
  for (const t of TESTS) {
    assert.ok(AREAS.some((a) => a.key === t.area), `unknown area ${t.area}`);
    assert.ok(t.ref > 0 && t.scale > 0, `bad reference for ${t.key}`);
  }
  const results = {};
  for (const t of TESTS) results[t.key] = { key: t.key, value: t.ref };
  const scored = scoreResults(results);
  assert.equal(scored.complete, true);
  for (const t of TESTS) assert.ok(Math.abs(scored.tests[t.key].score - 1000) < 1e-6, `test ${t.key} score`);
  for (const a of AREAS) assert.ok(Math.abs(scored.areas[a.key].score - 1000) < 1e-6, `area ${a.key} score`);
  assert.ok(Math.abs(scored.score - 1000) < 1e-6, 'overall score');
  assert.equal(scored.tier.name, 'ARTERIAL');

  // A missing test lowers only its area, keeps complete=false, and still yields a score.
  const partial = { ...results };
  delete partial.simd;
  const partialScored = scoreResults(partial);
  assert.equal(partialScored.complete, false);
  assert.ok(partialScored.areas.compute.score < 1000);
  assert.ok(partialScored.score > 0 && partialScored.score < 1000);
  assert.equal(partialScored.tier.name, 'INCOMPLETE');

  // Dropping a whole area also penalizes the index instead of renormalizing weights.
  const noGpu = { ...results };
  delete noGpu.webgl;
  delete noGpu.voronoi;
  const noGpuScored = scoreResults(noGpu);
  assert.equal(noGpuScored.complete, false);
  assert.ok(noGpuScored.score < 1000);

  // Stored scoring snapshot survives later protocol-independent reads and ignores result mutation.
  const scoring = buildScoring(results);
  assert.equal(scoring.protocol, PROTOCOL_VERSION);
  assert.equal(scoring.defs.tests.length, TESTS.length);
  const run = { results, scoring, protocol: PROTOCOL_VERSION };
  const resolved = resolveScoring(run);
  assert.ok(Math.abs(resolved.score - 1000) < 1e-6);
  const mutated = { ...run, results: {} };
  const resolvedAfter = resolveScoring(mutated);
  assert.ok(Math.abs(resolvedAfter.score - 1000) < 1e-6, 'stored scoring must win over recomputation');
  assert.equal(resolvedAfter.tests.int, scoring.tests.int);
  // Legacy run without scoring snapshot falls back to current definitions.
  const legacy = resolveScoring({ results: { int: { value: TESTS[0].ref } }, protocol: 1 });
  assert.ok(legacy.score > 0);
  assert.equal(legacy.complete, false);
  assert.equal(legacy.tier.name, 'INCOMPLETE');
});

await test('protocol: colors are sanitized and user agents parsed', () => {
  assert.equal(safeColor('#AbC'), '#AbC');
  assert.equal(safeColor('#ff2442'), '#ff2442');
  assert.equal(safeColor('red; background: url(https://evil.invalid/x)'), '#ff2442');
  assert.equal(safeColor('url(https://evil.invalid/x)', '#123456'), '#123456');
  const chrome = parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/121.0.0.0 Safari/537.36');
  assert.equal(chrome.browser, 'Chrome');
  assert.equal(chrome.browserVersion, '121.0.0.0');
  assert.equal(chrome.platform, 'Windows');
  const ios = parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1');
  assert.equal(ios.browser, 'Chrome');
  assert.equal(ios.platform, 'iOS');
});

await test('storage: export stays clean, import merges, write failures are reported', async () => {
  const mem = new Map();
  let failWrites = false;
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => {
      if (failWrites) throw new Error('quota exceeded');
      mem.set(k, String(v));
    },
    removeItem: (k) => {
      if (failWrites) throw new Error('quota exceeded');
      mem.delete(k);
    },
  };
  try {
    const storage = await import('../web/js/storage.js');
    const base = {
      id: 'run-a',
      timestamp: '2026-01-02T00:00:00.000Z',
      protocol: PROTOCOL_VERSION,
      results: { int: { value: TESTS[0].ref } },
      version: { tag: 'current' },
      scoring: { protocol: PROTOCOL_VERSION, score: 900, complete: true, areas: {}, tests: {}, defs: [] },
    };
    const first = storage.saveRun(base);
    assert.equal(first.saved, true);
    assert.equal(first.runs.length, 1);
    const exported = JSON.parse(storage.exportRuns(first.runs));
    assert.equal(exported.runs[0].imported, undefined, 'export must not mark runs as imported');

    const incoming = JSON.stringify({
      runs: [{ ...base, id: 'run-b', timestamp: '2026-01-03T00:00:00.000Z' }, { ...base, id: 'run-b' }],
    });
    const imported = storage.importRuns(incoming);
    assert.equal(imported.saved, true);
    assert.equal(imported.added, 1);
    assert.equal(imported.runs.length, 2);
    assert.equal(imported.runs[0].id, 'run-b');
    assert.equal(imported.runs[0].imported, true);
    const reexported = JSON.parse(storage.exportRuns(imported.runs));
    assert.ok(reexported.runs.every((r) => r.imported === undefined), 're-export must strip imported flags');

    failWrites = true;
    const failedSave = storage.saveRun({ ...base, id: 'run-c' });
    assert.equal(failedSave.saved, false);
    const failedImport = storage.importRuns(JSON.stringify({ runs: [{ ...base, id: 'run-d' }] }));
    assert.equal(failedImport.saved, false);
    const failedDelete = storage.deleteRun('run-a');
    assert.equal(failedDelete.saved, false);
    assert.equal(storage.clearRuns().saved, false);
  } finally {
    delete globalThis.localStorage;
  }
});

await test('report card sanitizes imported colors and marks incomplete runs', () => {
  const run = {
    id: 'bad-run',
    timestamp: '2026-01-02T00:00:00.000Z',
    protocol: PROTOCOL_VERSION,
    results: { int: { value: TESTS[0].ref } },
    version: { tag: 'current', bloodVersion: '0.0.26' },
    device: {},
    scoring: {
      protocol: PROTOCOL_VERSION,
      score: 500,
      complete: false,
      areas: { compute: 500 },
      tests: { int: 1000 },
      defs: {
        tests: [{ key: 'int', area: 'compute', name: 'Integer Mix', unit: 'Gmix/s', scale: 1e-9, ref: 1e9, decimals: 2 }],
        areas: [{ key: 'compute', name: 'Compute', weight: 1, color: '#ff2442; background: url(https://evil.invalid/x)', short: 'CPU' }],
      },
    },
  };
  const html = reportCardHtml(run);
  assert.ok(!html.includes('evil.invalid'), 'malicious color must not leak into report markup');
  assert.ok(!html.includes('url('), 'CSS url() must not leak into report markup');
  assert.match(html, /badge-warn/);
  assert.match(html, /INCOMPLETE/);
});

if (!WASM_ARG && existsSync(path.join(ROOT, 'dist', 'bundle.js'))) {
  await test('standalone bundle is a classic script with the compiled wasm embedded', () => {
    const bundle = readFileSync(path.join(ROOT, 'dist', 'bundle.js'), 'utf8');
    new vm.Script(bundle, { filename: 'dist/bundle.js' });
    const match = bundle.match(/"wasmBase64":"([A-Za-z0-9+/=]+)"/);
    assert.ok(match, 'bundle must embed wasmBase64');
    assert.ok(Buffer.from(match[1], 'base64').equals(wasmBytes), 'embedded wasm must match compiled wasm');
    assert.match(bundle, /globalThis\.__BLOODBENCH__ = runtime/);
    assert.match(bundle, /"manifest":\{"schema":1/);
    const html = readFileSync(path.join(ROOT, 'dist', 'index.html'), 'utf8');
    assert.match(html, /<script src="\.\/bundle\.js" defer><\/script>/);
    assert.ok(!/type="module"/.test(html), 'index.html must not require module scripts');
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'dist', 'versions.json'), 'utf8'));
    assert.equal(manifest.versions[0].tag, 'current');
    assert.equal(manifest.current.tag, 'current');
  });
}

if (WANT_PERF) {
  const MB = 1024 * 1024;
  const pMem = alloc(32 * MB);
  const pCopy = alloc(16 * MB);
  const pHash = alloc(4 * MB);
  const pJson = alloc(2 * MB + 65536);
  xorshiftFill(new Uint32Array(ex.memory.buffer, pMem, (32 * MB) / 4), 0x9e3779b9);
  xorshiftFill(new Uint32Array(ex.memory.buffer, pHash, (4 * MB) / 4), 0x12345678);
  const json = new TextEncoder().encode(buildNdjson(2 * MB));
  new Uint8Array(ex.memory.buffer, pJson, json.length).set(json);

  const bench = (name, fn, work, iters = 3) => {
    fn();
    let best = Infinity;
    for (let i = 0; i < iters; i++) {
      const t0 = performance.now();
      fn();
      const dt = performance.now() - t0;
      if (dt < best) best = dt;
    }
    const rate = work / (best / 1000);
    process.stdout.write(`perf ${name.padEnd(12)} ${best.toFixed(2).padStart(8)} ms  ${rate.toExponential(3)} ops/s\n`);
  };
  bench('int 2M', () => ex.bb_int(1n, 2_000_000n), 2_000_000 * 4);
  bench('mandel 64k', () => ex.bb_mandel(65536n), 2714368);
  bench('simd 2M', () => ex.bb_simd_fp(1n, 2_000_000n), 2_000_000 * 128);
  bench('blake3 4MiB', () => ex.bb_blake3(pHash, 4 * MB), 4 * MB);
  bench('sha256 4MiB', () => ex.bb_sha256(pHash, 4 * MB), 4 * MB);
  bench('json 2MiB', () => ex.bb_json(pJson, json.length), json.length);
  bench('read 32MiB', () => ex.bb_mem_read(pMem, 32 * MB), 32 * MB);
  bench('write 32MiB', () => ex.bb_mem_write(pMem, 32 * MB, 1n), 32 * MB);
  bench('copy 16MiB', () => ex.bb_mem_copy(pMem, 16 * MB, pCopy, 16 * MB), 32 * MB);
  bench('random 1M', () => ex.bb_mem_random(pMem, 32 * MB, 7n, 1_000_000n), 1_000_000);
}

process.stdout.write(`\n${passed} passed, ${failures.length} failed  (${wasmBytes.byteLength.toLocaleString('en-US')} bytes wasm, protocol v${PROTOCOL_VERSION})\n`);
if (failures.length) process.exit(1);
