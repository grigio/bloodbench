// BloodBench WASM engine loader and benchmark runner.
// All heavy kernels live in bloodbench.wasm (compiled from Blood). This module allocates
// shared buffers, generates deterministic fixtures, calibrates iteration counts and
// measures rates with repeated timed samples.

import { TEST_BY_KEY } from './protocol.js';

const MiB = 1024 * 1024;

export const FIXTURE = {
  memBytes: 32 * MiB,
  copyBytes: 16 * MiB,
  hashBytes: 4 * MiB,
  jsonMaxBytes: 2 * MiB + 65536,
  jsonLimit: 2 * MiB,
  jsonExpected: 0xae22fe37c14a30b3n,
  rejected: 0xdeadbeefdeadbeefn,
  seed: 1n,
};

const u64 = (v) => BigInt.asUintN(64, BigInt(v));
const hex64 = (v) => `0x${u64(v).toString(16).padStart(16, '0')}`;

function yieldUI() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function median(values) {
  const xs = [...values].sort((a, b) => a - b);
  if (!xs.length) return 0;
  const mid = xs.length >> 1;
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

function abortError() {
  try {
    return new DOMException('Benchmark cancelled', 'AbortError');
  } catch {
    const err = new Error('Benchmark cancelled');
    err.name = 'AbortError';
    return err;
  }
}

function checkAbort(signal) {
  if (signal && signal.aborted) throw abortError();
}

/** Deterministic NDJSON fixture, byte-identical to the generator in tests/smoke.mjs. */
export function buildJsonFixture(limit = FIXTURE.jsonLimit) {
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

function base64ToBytes(base64) {
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  throw new Error('Base64 decoding is not available in this environment');
}

/**
 * Load the Blood wasm engine from a URL (dev/HTTP mode) or embedded data.
 * Embedded sources: { base64, label } or an ArrayBuffer / typed array.
 */
export async function loadWasmEngine(source) {
  let bytes;
  if (typeof source === 'string') {
    const res = await fetch(source, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Could not load ${source}: HTTP ${res.status}`);
    bytes = await res.arrayBuffer();
  } else if (source && typeof source.base64 === 'string') {
    bytes = base64ToBytes(source.base64);
  } else if (source instanceof ArrayBuffer) {
    bytes = source;
  } else if (ArrayBuffer.isView(source)) {
    bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
  } else {
    throw new Error('Unsupported wasm engine source');
  }
  const mod = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length) {
    throw new Error(`Unexpected wasm imports: ${imports.map((i) => i.name).join(', ')}`);
  }
  const inst = await WebAssembly.instantiate(mod, {});
  const ex = inst.exports;
  if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();
  const required = [
    'memory', 'blood_alloc', 'blood_free',
    'bb_int', 'bb_mandel', 'bb_simd_fp', 'bb_blake3', 'bb_sha256', 'bb_json',
    'bb_mem_read', 'bb_mem_write', 'bb_mem_copy', 'bb_mem_random',
  ];
  for (const name of required) {
    if (!(name in ex)) throw new Error(`The wasm engine is missing export ${name}`);
  }

  const alloc = (size) => {
    const ptr = ex.blood_alloc(size, 64) >>> 0;
    if (!ptr) throw new Error(`blood_alloc(${size}) failed`);
    return ptr;
  };

  // Allocate every fixture before creating JS views; the runtime must not grow afterwards.
  const ptrMem = alloc(FIXTURE.memBytes);
  const ptrCopy = alloc(FIXTURE.copyBytes);
  const ptrHash = alloc(FIXTURE.hashBytes);
  const ptrJson = alloc(FIXTURE.jsonMaxBytes);

  // Deterministic xorshift32 fill for the memory and hash buffers.
  let s = 0x9e3779b9;
  const next = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
  const hashWords = new Uint32Array(ex.memory.buffer, ptrHash, FIXTURE.hashBytes / 4);
  for (let i = 0; i < hashWords.length; i++) hashWords[i] = next();
  const memWords = new Uint32Array(ex.memory.buffer, ptrMem, FIXTURE.memBytes / 4);
  for (let i = 0; i < memWords.length; i++) memWords[i] = next();
  const copyWords = new Uint32Array(ex.memory.buffer, ptrCopy, FIXTURE.copyBytes / 4);
  copyWords.fill(0xa5a5a5a5);

  // JSON NDJSON fixture.
  const jsonBytes = new TextEncoder().encode(buildJsonFixture());
  if (jsonBytes.length > FIXTURE.jsonMaxBytes) throw new Error('JSON fixture overflow');
  new Uint8Array(ex.memory.buffer, ptrJson, jsonBytes.length).set(jsonBytes);
  const jsonLen = jsonBytes.length;

  // Self-check at load time: the JSON kernel must accept the fixture with the expected digest.
  const jsonCheck = u64(ex.bb_json(ptrJson, jsonLen));
  if (jsonCheck !== FIXTURE.jsonExpected) {
    throw new Error(`JSON fixture checksum mismatch: ${hex64(jsonCheck)} != ${hex64(FIXTURE.jsonExpected)}`);
  }

  return {
    exports: ex,
    meta: {
      wasmBytes: bytes.byteLength,
      memoryBytes: ex.memory.buffer.byteLength,
      fixtures: {
        memBytes: FIXTURE.memBytes,
        copyBytes: FIXTURE.copyBytes,
        hashBytes: FIXTURE.hashBytes,
        jsonBytes: jsonLen,
      },
    },
    pointers: { mem: ptrMem, copy: ptrCopy, hash: ptrHash, json: ptrJson },
  };
}

/** Calibrate an iteration count so one kernel call takes roughly `targetMs`. */
function calibrate(fn, start, targetMs, min, max) {
  let iters = Math.max(min, Math.min(max, Math.round(start)));
  let ms = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = performance.now();
    fn(iters);
    ms = Math.max(performance.now() - t0, 0.02);
    if (attempt > 0 && ms >= targetMs * 0.35 && ms <= targetMs * 2.5) break;
    iters = Math.max(min, Math.min(max, Math.round(iters * (targetMs / ms))));
  }
  return { iters, probeMs: ms };
}

/**
 * Run every wasm benchmark test, in the same order as TESTS in protocol.js.
 * hooks: { onStart(key, def), onSample(key, rate, index), onDone(key, result, def), onError(key, err, def) }
 */
export async function runWasmTests(engine, hooks = {}, opts = {}) {
  const ex = engine.exports;
  const ptr = engine.pointers;
  const mobile = !!opts.mobile;
  const signal = opts.signal || null;
  const sampleMs = opts.sampleMs ?? (mobile ? 110 : 150);
  const numSamples = opts.samples ?? 3;
  const warmupMs = mobile ? 18 : 28;
  const targetPerCall = 40;
  const results = {};

  const notify = async () => {
    if (hooks.onYield) await hooks.onYield();
    else await yieldUI();
  };

  // Kernel with an iteration parameter. workOf(iters, returned) returns work units per call.
  async function measureParam(key, makeCall, workOf, start, min, max) {
    const def = TEST_BY_KEY[key];
    checkAbort(signal);
    if (hooks.onStart) hooks.onStart(key, def);
    const { iters } = calibrate((n) => makeCall(n), start, targetPerCall, min, max);

    const warmStart = performance.now();
    let checksum = 0n;
    let returned = 0n;
    do {
      returned = makeCall(iters);
      checksum = u64(returned);
      checkAbort(signal);
    } while (performance.now() - warmStart < warmupMs);

    const expected = checksum;
    const workPerCall = workOf(iters, returned);
    const rates = [];
    for (let sample = 0; sample < numSamples; sample++) {
      checkAbort(signal);
      await notify();
      const t0 = performance.now();
      let work = 0;
      let calls = 0;
      let elapsed = 0;
      do {
        checksum = u64(makeCall(iters));
        if (checksum !== expected) throw new Error(`${key}: checksum changed during run`);
        work += workOf(iters, checksum);
        calls += 1;
        elapsed = performance.now() - t0;
        if (signal && signal.aborted) throw abortError();
      } while (elapsed < sampleMs && calls < 100000);
      const rate = work / (elapsed / 1000);
      rates.push(rate);
      if (hooks.onSample) hooks.onSample(key, rate, sample, numSamples);
    }
    const result = {
      key,
      value: median(rates),
      samples: rates,
      checksum: hex64(checksum),
      meta: { iters, workPerCall },
    };
    results[key] = result;
    if (hooks.onDone) hooks.onDone(key, result, def);
    await notify();
  }

  // Kernel with fixed work per call (one full pass over a fixture buffer).
  async function measureFixed(key, call, work, meta = {}) {
    const def = TEST_BY_KEY[key];
    checkAbort(signal);
    if (hooks.onStart) hooks.onStart(key, def);
    const warmStart = performance.now();
    let checksum = 0n;
    let expected = null;
    do {
      checksum = u64(call());
      if (expected === null) expected = checksum;
      else if (checksum !== expected) throw new Error(`${key}: non-deterministic checksum`);
      checkAbort(signal);
    } while (performance.now() - warmStart < warmupMs);
    if (expected === FIXTURE.rejected) throw new Error(`${key}: kernel rejected its input`);

    const rates = [];
    for (let sample = 0; sample < numSamples; sample++) {
      checkAbort(signal);
      await notify();
      const t0 = performance.now();
      let calls = 0;
      let elapsed = 0;
      do {
        checksum = u64(call());
        if (checksum !== expected) throw new Error(`${key}: checksum changed during run`);
        calls += 1;
        elapsed = performance.now() - t0;
        if (signal && signal.aborted) throw abortError();
      } while (elapsed < sampleMs && calls < 100000);
      const rate = (work * calls) / (elapsed / 1000);
      rates.push(rate);
      if (hooks.onSample) hooks.onSample(key, rate, sample, numSamples);
    }
    const result = {
      key,
      value: median(rates),
      samples: rates,
      checksum: hex64(checksum),
      meta: { ...meta, workPerCall: work },
    };
    results[key] = result;
    if (hooks.onDone) hooks.onDone(key, result, def);
    await notify();
  }

  async function guarded(key, fn) {
    try {
      await fn();
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      const def = TEST_BY_KEY[key] || { key };
      const message = String((err && err.message) || err);
      results[key] = { key, error: message };
      if (hooks.onError) hooks.onError(key, err, def);
      await notify();
    }
  }

  // Compute: integer mix (4 mixes per round).
  await guarded('int', () => measureParam(
    'int',
    (n) => ex.bb_int(FIXTURE.seed, BigInt(n)),
    (n) => n * 4,
    500_000, 64_000, 4_000_000_000,
  ));

  // Compute: Mandelbrot (work = total inner steps returned by bb_mandel).
  await guarded('fp', () => measureParam(
    'fp',
    (n) => ex.bb_mandel(BigInt(n)),
    (n, returned) => Number(returned),
    32_768, 4_096, 50_000_000,
  ));

  // Compute: SIMD f32 (128 FLOPs per iteration).
  await guarded('simd', () => measureParam(
    'simd',
    (n) => ex.bb_simd_fp(FIXTURE.seed, BigInt(n)),
    (n) => n * 128,
    500_000, 64_000, 2_000_000_000,
  ));

  // Memory: read, write, copy (read + write traffic counted), random.
  await guarded('memRead', () => measureFixed(
    'memRead',
    () => ex.bb_mem_read(ptr.mem, FIXTURE.memBytes),
    FIXTURE.memBytes,
    { bufferBytes: FIXTURE.memBytes },
  ));
  await guarded('memWrite', () => measureFixed(
    'memWrite',
    () => ex.bb_mem_write(ptr.mem, FIXTURE.memBytes, FIXTURE.seed),
    FIXTURE.memBytes,
    { bufferBytes: FIXTURE.memBytes },
  ));
  await guarded('memCopy', () => measureFixed(
    'memCopy',
    () => ex.bb_mem_copy(ptr.mem, FIXTURE.copyBytes, ptr.copy, FIXTURE.copyBytes),
    FIXTURE.copyBytes * 2,
    { bufferBytes: FIXTURE.copyBytes, traffic: 'read + write' },
  ));
  await guarded('memRandom', () => measureParam(
    'memRandom',
    (n) => ex.bb_mem_random(ptr.mem, FIXTURE.memBytes, 7n, BigInt(n)),
    (n) => n & ~3,
    524_288, 16_384, 500_000_000,
  ));

  // Crypto: fixed 4 MiB buffers.
  await guarded('blake3', () => measureFixed(
    'blake3',
    () => ex.bb_blake3(ptr.hash, FIXTURE.hashBytes),
    FIXTURE.hashBytes,
    { bufferBytes: FIXTURE.hashBytes },
  ));
  await guarded('sha256', () => measureFixed(
    'sha256',
    () => ex.bb_sha256(ptr.hash, FIXTURE.hashBytes),
    FIXTURE.hashBytes,
    { bufferBytes: FIXTURE.hashBytes },
  ));

  // Data: NDJSON fixture.
  await guarded('json', () => measureFixed(
    'json',
    () => ex.bb_json(ptr.json, engine.meta.fixtures.jsonBytes),
    engine.meta.fixtures.jsonBytes,
    { bufferBytes: engine.meta.fixtures.jsonBytes },
  ));

  return results;
}
