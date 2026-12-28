// BloodBench protocol: single source of truth for tests, scoring, formatting and device info.
// Bump PROTOCOL_VERSION whenever benchmarks, fixtures, references or weights change in a way
// that makes raw scores from different versions incomparable.

export const PROTOCOL_VERSION = 1;
export const SCHEMA_VERSION = 1;

export const WASM_URL = './bloodbench.wasm';
export const VERSION_URL = './version.json';

// Raw values are stored in base units (mixes/s, steps/s, FLOP/s, bytes/s, lookups/s, pixels/s).
// `scale` converts raw to the displayed unit. `ref` is the raw value that scores 1000 points.
export const TESTS = [
  {
    key: 'int',
    area: 'compute',
    name: 'Integer Mix',
    blurb: 'Four interleaved 64-bit splitmix chains per round, compiled from Blood to wasm.',
    unit: 'Gmix/s',
    scale: 1e-9,
    ref: 1.0e9,
    decimals: 2,
  },
  {
    key: 'fp',
    area: 'compute',
    name: 'Float Mandelbrot',
    blurb: 'Scalar f64 Mandelbrot over a 64x64 tile, 96-step cap, every escape counted.',
    unit: 'Mstep/s',
    scale: 1e-6,
    ref: 600e6,
    decimals: 1,
  },
  {
    key: 'simd',
    area: 'compute',
    name: 'SIMD f32 Math',
    blurb: 'Four independent f32x4 chains, 16 vector multiply-adds per step (128 FLOPs).',
    unit: 'GFLOP/s',
    scale: 1e-9,
    ref: 24e9,
    decimals: 1,
  },
  {
    key: 'memRead',
    area: 'memory',
    name: 'RAM Read',
    blurb: 'Sequential read of a 32 MiB buffer with four u32x4 accumulators.',
    unit: 'GB/s',
    scale: 1e-9,
    ref: 35e9,
    decimals: 1,
  },
  {
    key: 'memWrite',
    area: 'memory',
    name: 'RAM Write',
    blurb: 'Sequential write of a 32 MiB buffer with rotating u32x4 patterns.',
    unit: 'GB/s',
    scale: 1e-9,
    ref: 30e9,
    decimals: 1,
  },
  {
    key: 'memCopy',
    area: 'memory',
    name: 'RAM Copy',
    blurb: '16 MiB memcpy with u8x16 loads and stores (read + write traffic counted).',
    unit: 'GB/s',
    scale: 1e-9,
    ref: 25e9,
    decimals: 1,
  },
  {
    key: 'memRandom',
    area: 'memory',
    name: 'RAM Random',
    blurb: 'Four interleaved LCG streams reading 64-bit words across a 32 MiB buffer.',
    unit: 'Mlook/s',
    scale: 1e-6,
    ref: 300e6,
    decimals: 1,
  },
  {
    key: 'blake3',
    area: 'crypto',
    name: 'BLAKE3',
    blurb: 'Blood std.hash.blake3 hashing a 4 MiB buffer, SIMD128 build.',
    unit: 'GB/s',
    scale: 1e-9,
    ref: 2.0e9,
    decimals: 2,
  },
  {
    key: 'sha256',
    area: 'crypto',
    name: 'SHA-256',
    blurb: 'Blood std.crypto.sha256 hashing the same 4 MiB buffer.',
    unit: 'MB/s',
    scale: 1e-6,
    ref: 480e6,
    decimals: 0,
  },
  {
    key: 'json',
    area: 'data',
    name: 'JSON NDJSON',
    blurb: '2 MiB of NDJSON records decoded through std.json.Framer in Blood.',
    unit: 'MB/s',
    scale: 1e-6,
    ref: 450e6,
    decimals: 0,
  },
  {
    key: 'webgl',
    area: 'gpu',
    name: 'WebGL Shader',
    blurb: 'Animated kaleidoscopic plasma fractal, 32 iterations per pixel, GPU timed.',
    unit: 'MPix/s',
    scale: 1e-6,
    ref: 100e6,
    decimals: 1,
  },
];

export const AREAS = [
  { key: 'compute', name: 'Compute', weight: 0.30, color: '#ff2d46', short: 'WASM CPU' },
  { key: 'memory', name: 'Memory', weight: 0.25, color: '#ff7a3d', short: 'RAM R/W' },
  { key: 'crypto', name: 'Crypto', weight: 0.15, color: '#ff4fa3', short: 'Hashes' },
  { key: 'data', name: 'Data', weight: 0.10, color: '#ffc53d', short: 'JSON' },
  { key: 'gpu', name: 'WebGL GPU', weight: 0.20, color: '#e01236', short: 'Shader' },
];

export const TIERS = [
  { min: 1800, name: 'SANGUINE', blurb: 'Top-tier hardware. Blood runs ice cold here.' },
  { min: 1200, name: 'AORTIC', blurb: 'High-pressure performance with headroom to spare.' },
  { min: 750, name: 'ARTERIAL', blurb: 'Strong, steady flow. A capable machine.' },
  { min: 400, name: 'CAPILLARY', blurb: 'Modest hardware with a healthy pulse.' },
  { min: 0, name: 'VENOUS', blurb: 'Slow return, but every drop still counts.' },
];

export const TEST_BY_KEY = Object.fromEntries(TESTS.map((t) => [t.key, t]));
export const AREA_BY_KEY = Object.fromEntries(AREAS.map((a) => [a.key, a]));

export function geometricMean(values) {
  const xs = values.filter((v) => Number.isFinite(v) && v > 0);
  if (!xs.length) return 0;
  const sum = xs.reduce((acc, v) => acc + Math.log(v), 0);
  return Math.exp(sum / xs.length);
}

export function tierFor(score) {
  return TIERS.find((t) => score >= t.min) || TIERS[TIERS.length - 1];
}

/** Compute per-test scores, area scores (geometric mean inside an area), weighted overall index. */
export function scoreResults(results, defs = null) {
  const testDefs = defs?.tests || TESTS;
  const areaDefs = defs?.areas || AREAS;
  const tests = {};
  const byArea = {};
  for (const def of testDefs) {
    const r = results[def.key];
    if (!r || !Number.isFinite(r.value) || r.value <= 0 || r.error) continue;
    const score = 1000 * (r.value / def.ref);
    tests[def.key] = { ...r, score };
    (byArea[def.area] ||= []).push(score);
  }
  const areas = {};
  let weightSum = 0;
  let logSum = 0;
  for (const area of areaDefs) {
    const list = byArea[area.key] || [];
    if (!list.length) continue;
    const score = geometricMean(list);
    areas[area.key] = { score, weight: area.weight, tests: list.length };
    weightSum += area.weight;
    logSum += area.weight * Math.log(score);
  }
  const overall = weightSum > 0 ? Math.exp(logSum / weightSum) : 0;
  return {
    tests,
    areas,
    score: overall,
    tier: tierFor(overall),
    complete: Object.keys(tests).length === testDefs.length,
  };
}

/**
 * Snapshot of the active protocol definitions. Stored inside each run so that older runs
 * stay readable even after a newer benchmark version changes fixtures, references or weights.
 */
export function scoringDefs() {
  return {
    tests: TESTS.map(({ key, area, name, unit, scale, ref, decimals }) => ({
      key, area, name, unit, scale, ref, decimals,
    })),
    areas: AREAS.map(({ key, name, weight, color, short }) => ({
      key, name, weight, color, short,
    })),
  };
}

/** Compute the persistent scoring block for a finished run. */
export function buildScoring(results) {
  const defs = scoringDefs();
  const scored = scoreResults(results, defs);
  const areas = {};
  for (const [key, value] of Object.entries(scored.areas)) areas[key] = value.score;
  const tests = {};
  for (const [key, value] of Object.entries(scored.tests)) tests[key] = value.score;
  return {
    protocol: PROTOCOL_VERSION,
    score: scored.score,
    tier: { name: scored.tier.name, blurb: scored.tier.blurb },
    areas,
    tests,
    complete: scored.complete,
    defs,
  };
}

/**
 * Resolve scoring for any run: uses the stored snapshot when present and otherwise falls
 * back to scoring with the current protocol definitions (legacy or hand-made runs).
 */
export function resolveScoring(run) {
  const stored = run.scoring;
  if (stored && stored.defs && Array.isArray(stored.defs.tests)) {
    const score = Number.isFinite(stored.score) ? stored.score : 0;
    return {
      protocol: stored.protocol ?? run.protocol ?? null,
      score,
      tier: stored.tier && stored.tier.name ? stored.tier : tierFor(score),
      areas: stored.areas || {},
      tests: stored.tests || {},
      complete: !!stored.complete,
      defs: stored.defs,
    };
  }
  const defs = scoringDefs();
  const scored = scoreResults(run.results || {}, defs);
  const areas = {};
  for (const [key, value] of Object.entries(scored.areas)) areas[key] = value.score;
  const tests = {};
  for (const [key, value] of Object.entries(scored.tests)) tests[key] = value.score;
  return {
    protocol: run.protocol ?? PROTOCOL_VERSION,
    score: scored.score,
    tier: { name: scored.tier.name, blurb: scored.tier.blurb },
    areas,
    tests,
    complete: scored.complete,
    defs,
  };
}

export function formatNumber(value, decimals = 1) {
  if (!Number.isFinite(value)) return 'n/a';
  if (value >= 1000) return Math.round(value).toLocaleString('en-US');
  if (value >= 100) return value.toFixed(Math.min(decimals, 1));
  return value.toFixed(decimals);
}

export function formatMetric(def, rawValue) {
  return `${formatNumber(rawValue * def.scale, def.decimals)} ${def.unit}`;
}

export function formatScore(score) {
  if (!Number.isFinite(score) || score <= 0) return 'n/a';
  return Math.round(score).toLocaleString('en-US');
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'n/a';
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export function formatDate(iso, withTime = true) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return String(iso || '');
  const date = d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  if (!withTime) return date;
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `${date}, ${time}`;
}

/** Parse browser / platform from the user agent without external dependencies. */
export function parseUserAgent(ua = '', uaData = null) {
  const out = { browser: 'Browser', browserVersion: '', platform: '' };
  const checks = [
    [/Edg\/([\d.]+)/, 'Edge'],
    [/OPR\/([\d.]+)/, 'Opera'],
    [/Firefox\/([\d.]+)/, 'Firefox'],
    [/Chrome\/([\d.]+)/, 'Chrome'],
    [/Version\/([\d.]+).*Safari/, 'Safari'],
  ];
  for (const [re, name] of checks) {
    const m = ua.match(re);
    if (m) {
      out.browser = name;
      out.browserVersion = m[1] || '';
      break;
    }
  }
  if (out.browser === 'Browser' && uaData && Array.isArray(uaData.brands)) {
    const brand = uaData.brands.find((b) => !/not.a.brand/i.test(b.brand));
    if (brand) {
      out.browser = brand.brand;
      out.browserVersion = brand.version || '';
    }
  }
  const platform = (uaData && uaData.platform) || '';
  const candidates = [
    [/Android/i, 'Android'],
    [/iPhone|iPad|iPod/i, 'iOS'],
    [/Windows NT/i, 'Windows'],
    [/Mac OS X|Macintosh/i, 'macOS'],
    [/CrOS/i, 'ChromeOS'],
    [/Linux/i, 'Linux'],
  ];
  if (platform) out.platform = platform;
  else {
    for (const [re, name] of candidates) {
      if (re.test(ua)) {
        out.platform = name;
        break;
      }
    }
  }
  return out;
}

export function detectDevice() {
  const ua = navigator.userAgent || '';
  const uaData = navigator.userAgentData || null;
  const parsed = parseUserAgent(ua, uaData);
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const mobile =
    (uaData && typeof uaData.mobile === 'boolean' ? uaData.mobile : false) ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (coarse && Math.min(screen.width, screen.height) < 900);
  return {
    userAgent: ua,
    browser: parsed.browser,
    browserVersion: parsed.browserVersion,
    platform: parsed.platform || 'Unknown',
    mobile,
    touch: (navigator.maxTouchPoints || 0) > 0,
    screenW: screen.width,
    screenH: screen.height,
    availW: screen.availWidth,
    availH: screen.availHeight,
    viewportW: window.innerWidth,
    viewportH: window.innerHeight,
    dpr: window.devicePixelRatio || 1,
    colorDepth: screen.colorDepth,
    cores: navigator.hardwareConcurrency || 0,
    memoryGB: typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : 0,
    language: navigator.language || '',
    timezone: (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
      } catch {
        return '';
      }
    })(),
    webglVersion: '',
    gpuVendor: '',
    gpuRenderer: '',
    displayHz: 0,
  };
}

export function formatDeviceLine(d) {
  const bits = [];
  if (d.browser) bits.push(`${d.browser}${d.browserVersion ? ` ${String(d.browserVersion).split('.')[0]}` : ''}`);
  if (d.platform) bits.push(d.platform);
  if (d.mobile) bits.push('Mobile');
  return bits.join(' / ') || 'Unknown device';
}
