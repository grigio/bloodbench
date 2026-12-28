// BloodBench application controller: boot, run orchestration, history, versions, report modal.

import {
  PROTOCOL_VERSION, SCHEMA_VERSION, TESTS, AREAS, TEST_BY_KEY, AREA_BY_KEY,
  WASM_URL, VERSION_URL, geometricMean, formatMetric, formatScore, formatDate,
  formatBytes, formatDeviceLine, detectDevice, resolveScoring, buildScoring, safeColor,
} from './protocol.js';

import { loadWasmEngine, runWasmTests } from './wasm.js';
import { GLRenderer } from './webgl.js';
import { STORAGE_KEY, loadRuns, saveRun, deleteRun, clearRuns, exportRuns, importRuns } from './storage.js';
import { reportCardHtml, downloadReportCardPNG, escapeHtml, screenLabel } from './report.js';

const $ = (id) => document.getElementById(id);

const els = {
  versionPill: $('versionPill'),
  footVersion: $('footVersion'),
  engineBanner: $('engineBanner'),
  runBtn: $('runBtn'),
  runIcon: $('runIcon'),
  runLabel: $('runLabel'),
  lastReportBtn: $('lastReportBtn'),
  runStatus: $('runStatus'),
  statusLabel: $('statusLabel'),
  statusPct: $('statusPct'),
  progressFill: $('progressFill'),
  statusSub: $('statusSub'),
  deviceChips: $('deviceChips'),
  testCards: $('testCards'),
  glCanvas: $('glCanvas'),
  reactorFrame: document.querySelector('.reactor-frame'),
  reactorLabel: $('reactorLabel'),
  reactorStat: $('reactorStat'),
  histCount: $('histCount'),
  exportBtn: $('exportBtn'),
  importInput: $('importInput'),
  clearBtn: $('clearBtn'),
  historyEmpty: $('historyEmpty'),
  historyContent: $('historyContent'),
  compareSub: $('compareSub'),
  baseSelect: $('baseSelect'),
  candSelect: $('candSelect'),
  compareBody: $('compareBody'),
  historyList: $('historyList'),
  versionsList: $('versionsList'),
  reportModal: $('reportModal'),
  reportCardHost: $('reportCardHost'),
  downloadCardBtn: $('downloadCardBtn'),
  copyJsonBtn: $('copyJsonBtn'),
  closeModalBtn: $('closeModalBtn'),
  toast: $('toast'),
};

const PLAY_ICON = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path fill="currentColor" d="M2.6 1.2v9.6L10.9 6z"/></svg>';
const STOP_ICON = '<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1.4" fill="currentColor"/></svg>';

const state = {
  version: null,
  manifest: null,
  engine: null,
  enginePromise: null,
  device: detectDevice(),
  gl: null,
  glInfo: null,
  running: false,
  abort: null,
  results: {},
  runs: loadRuns(),
  lastRun: null,
  activeRunId: null,
  activeTab: null,
  navReady: false,
  starting: false,
  clearArmed: false,
  clearTimer: 0,
  refreshPromise: null,
};

const TOTAL_TESTS = TESTS.length;

let toastTimer = 0;

function toast(message, kind = 'info') {
  els.toast.textContent = message;
  els.toast.className = `toast is-visible${kind === 'error' ? ' toast-error' : kind === 'success' ? ' toast-success' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 3400);
}

function isAbort(err) {
  return !!err && (err.name === 'AbortError' || err.code === 20);
}

function makeId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    // fall through
  }
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function getRow(key) {
  return els.testCards.querySelector(`.test-row[data-test="${key}"]`);
}

function getCard(areaKey) {
  return els.testCards.querySelector(`.area-card[data-area="${areaKey}"]`);
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

function buildCards() {
  const left = document.createElement('div');
  left.className = 'area-col';
  const right = document.createElement('div');
  right.className = 'area-col';
  const leftAreas = new Set(['compute', 'memory']);
  const glLabel = state.glInfo?.supported ? state.glInfo.version : 'unavailable';

  for (const area of AREAS) {
    const tests = TESTS.filter((t) => t.area === area.key);
    if (!tests.length) continue;
    const card = document.createElement('article');
    card.className = 'area-card';
    card.dataset.area = area.key;
    card.style.setProperty('--accent', area.color);

    const rows = tests.map((t) => `
      <div class="test-row" data-test="${escapeHtml(t.key)}" style="--accent:${escapeHtml(area.color)}">
        <div class="test-main">
          <div class="test-name"><span class="test-dot" aria-hidden="true"></span>${escapeHtml(t.name)}</div>
          <div class="test-blurb">${escapeHtml(t.blurb)}</div>
        </div>
        <div class="test-readout">
          <div class="test-metric" data-test-metric>ready</div>
          <div class="test-sub" data-test-sub>pending</div>
        </div>
      </div>`).join('');

    card.innerHTML = `
      <header class="area-head">
        <div class="area-title">
          <span class="area-dot" aria-hidden="true"></span>
          <span>${escapeHtml(area.name)}</span>
          <span class="area-weight">${Math.round(area.weight * 100)}%</span>
        </div>
        <div class="area-score-wrap">
          <div class="area-score" data-area-score>---</div>
          <div class="area-score-label">Area score</div>
        </div>
      </header>
      ${area.key === 'gpu' ? `
      <div class="gpu-note">
        <span>Kaleidoscope plasma + raymarched 3D Voronoi drops, 32 steps / pixel</span>
        <span data-gpu-ver>${escapeHtml(glLabel)}</span>
      </div>` : ''}
      <div class="test-list">${rows}</div>`;

    (leftAreas.has(area.key) ? left : right).appendChild(card);
  }

  els.testCards.replaceChildren(left, right);
}

function resetCards() {
  for (const row of els.testCards.querySelectorAll('.test-row')) {
    row.classList.remove('is-running', 'is-done', 'is-error');
    row.removeAttribute('title');
    const metric = row.querySelector('[data-test-metric]');
    const sub = row.querySelector('[data-test-sub]');
    if (metric) metric.textContent = 'ready';
    if (sub) sub.textContent = 'pending';
  }
  for (const card of els.testCards.querySelectorAll('.area-card')) {
    card.classList.remove('is-active', 'is-complete');
    const score = card.querySelector('[data-area-score]');
    if (score) score.textContent = '---';
  }
}

function clearRunningStates() {
  for (const row of els.testCards.querySelectorAll('.test-row.is-running')) {
    row.classList.remove('is-running');
    const metric = row.querySelector('[data-test-metric]');
    const sub = row.querySelector('[data-test-sub]');
    if (metric) metric.textContent = 'cancelled';
    if (sub) sub.textContent = 'not saved';
  }
  for (const card of els.testCards.querySelectorAll('.area-card.is-active')) card.classList.remove('is-active');
}

function setTestLive(key, metricText, subText) {
  const row = getRow(key);
  if (!row) return;
  row.classList.remove('is-done', 'is-error');
  row.classList.add('is-running');
  const metric = row.querySelector('[data-test-metric]');
  const sub = row.querySelector('[data-test-sub]');
  if (metric) metric.textContent = metricText;
  if (sub) sub.textContent = subText;
}

function setTestDone(key, def, result) {
  const row = getRow(key);
  if (!row) return;
  row.classList.remove('is-running', 'is-error');
  row.classList.add('is-done');
  const metric = row.querySelector('[data-test-metric]');
  const sub = row.querySelector('[data-test-sub]');
  const score = 1000 * (result.value / def.ref);
  if (metric) metric.textContent = formatMetric(def, result.value);
  if (sub) sub.innerHTML = `score <b>${formatScore(score)}</b>`;
  const parts = [];
  if (result.checksum) parts.push(`checksum ${result.checksum}`);
  if (result.meta?.iters) parts.push(`iters ${Number(result.meta.iters).toLocaleString('en-US')}`);
  if (result.meta?.internalSize) parts.push(`internal ${result.meta.internalSize}px`);
  row.title = parts.join(' / ');
}

function setTestError(key, err) {
  const row = getRow(key);
  if (!row) return;
  row.classList.remove('is-running', 'is-done');
  row.classList.add('is-error');
  const metric = row.querySelector('[data-test-metric]');
  const sub = row.querySelector('[data-test-sub]');
  if (metric) metric.textContent = 'failed';
  if (sub) sub.textContent = 'see report';
  row.title = String((err && err.message) || err);
}

function updateArea(areaKey) {
  const card = getCard(areaKey);
  if (!card) return;
  const defs = TESTS.filter((t) => t.area === areaKey);
  const scores = [];
  for (const def of defs) {
    const r = state.results[def.key];
    if (r && !r.error && Number.isFinite(r.value) && r.value > 0) scores.push(1000 * (r.value / def.ref));
  }
  const scoreEl = card.querySelector('[data-area-score]');
  // Match scoring coverage: missing tests pull the live area score down.
  const areaScore = scores.length ? geometricMean(scores) * (scores.length / defs.length) : 0;
  if (scoreEl) scoreEl.textContent = scores.length ? formatScore(areaScore) : '---';
  const rows = [...card.querySelectorAll('.test-row')];
  const anyRunning = rows.some((r) => r.classList.contains('is-running'));
  card.classList.toggle('is-active', anyRunning);
  const allSettled = rows.every((r) => r.classList.contains('is-done') || r.classList.contains('is-error'));
  card.classList.toggle('is-complete', allSettled && scores.length > 0);
}

// ---------------------------------------------------------------------------
// Device + WebGL setup
// ---------------------------------------------------------------------------

function setupGL() {
  try {
    const gl = new GLRenderer(els.glCanvas);
    state.gl = gl;
    const info = gl.info();
    if (!info.supported) {
      els.reactorFrame?.classList.add('no-webgl');
      els.reactorLabel.textContent = 'WEBGL REACTOR / UNAVAILABLE';
      return info;
    }
    state.device.webglVersion = info.version;
    state.device.gpuVendor = info.vendor;
    state.device.gpuRenderer = info.renderer;
    gl.startIdle();
    return info;
  } catch (err) {
    if (els.reactorFrame) els.reactorFrame.classList.add('no-webgl');
    els.reactorLabel.textContent = 'WEBGL REACTOR / UNAVAILABLE';
    return { supported: false, error: String((err && err.message) || err) };
  }
}

function renderDeviceChips() {
  const d = state.device;
  const gl = state.glInfo || {};
  const major = d.browserVersion ? String(d.browserVersion).split('.')[0] : '';
  const chips = [];
  chips.push({ k: 'Browser', v: `${d.browser}${major ? ` ${major}` : ''}`, title: d.userAgent });
  chips.push({ k: 'OS', v: `${d.platform}${d.mobile ? ' mobile' : ''}${d.touch ? ' touch' : ''}`, title: `Language ${d.language || 'n/a'} / ${d.timezone || 'n/a'}` });
  chips.push({
    k: 'Screen',
    v: `${d.screenW} x ${d.screenH} @ ${Number(d.dpr || 1).toFixed(Number(d.dpr || 1) % 1 ? 2 : 0)}x`,
    title: `Screen ${d.screenW} x ${d.screenH} CSS px, ${d.dpr}x DPR, ${d.colorDepth}-bit color, available ${d.availW} x ${d.availH}`,
  });
  chips.push({ k: 'Viewport', v: `${d.viewportW} x ${d.viewportH}`, title: 'Browser viewport at page load', optional: true });
  if (d.cores) chips.push({ k: 'CPU', v: `${d.cores} threads`, title: 'navigator.hardwareConcurrency (logical threads exposed to the browser)' });
  if (d.memoryGB) chips.push({ k: 'RAM', v: `${d.memoryGB} GB+`, title: 'navigator.deviceMemory coarse lower bound', optional: true });
  if (gl.supported) {
    chips.push({ k: 'WebGL', v: `${gl.version}${gl.highp ? '' : ' mediump'}`, title: 'WebGL version and fragment shader float precision' });
    if (gl.renderer) chips.push({ k: 'GPU', v: gl.renderer, title: `${gl.vendor || ''} / ${gl.renderer}`, optional: true, cls: 'chip-gpu' });
  } else {
    chips.push({ k: 'WebGL', v: 'unavailable', title: gl.error || 'WebGL is not supported' });
  }
  if (d.displayHz) chips.push({ k: 'Refresh', v: `~${d.displayHz} Hz`, title: 'Estimated from requestAnimationFrame cadence', optional: true });

  els.deviceChips.innerHTML = chips.map((c) => `<span class="chip${c.optional ? ' chip-optional' : ''}${c.cls ? ` ${c.cls}` : ''}" title="${escapeHtml(c.title || '')}"><span class="chip-k">${escapeHtml(c.k)}</span><span class="chip-v">${escapeHtml(c.v)}</span></span>`).join('');
}

function refreshDisplayHz() {
  if (state.device.displayHz > 0) return Promise.resolve(state.device.displayHz);
  if (state.refreshPromise) return state.refreshPromise;
  const p = measureRefreshRate().then((hz) => {
    if (hz > 0) {
      state.device.displayHz = hz;
      renderDeviceChips();
    }
    return state.device.displayHz;
  }).finally(() => {
    if (state.refreshPromise === p) state.refreshPromise = null;
  });
  state.refreshPromise = p;
  return p;
}

function measureRefreshRate(durationMs = 420) {
  return new Promise((resolve) => {
    if (document.visibilityState !== 'visible' || typeof requestAnimationFrame !== 'function') {
      resolve(0);
      return;
    }
    const times = [];
    let raf = 0;
    const start = performance.now();
    const tick = (now) => {
      times.push(now);
      if (now - start < durationMs) {
        raf = requestAnimationFrame(tick);
        return;
      }
      cancelAnimationFrame(raf);
      const deltas = [];
      for (let i = 3; i < times.length; i++) {
        const delta = times[i] - times[i - 1];
        if (delta > 3 && delta < 100) deltas.push(delta);
      }
      if (deltas.length < 3) {
        resolve(0);
        return;
      }
      deltas.sort((a, b) => a - b);
      const median = deltas[deltas.length >> 1];
      const raw = 1000 / median;
      let hz = Math.round(raw);
      const common = [30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 180, 200, 240, 300, 360];
      for (const c of common) {
        if (Math.abs(c - raw) / c < 0.06) {
          hz = c;
          break;
        }
      }
      resolve(hz >= 20 && hz <= 500 ? hz : 0);
    };
    raf = requestAnimationFrame(tick);
  });
}

function collectDevice() {
  const d = detectDevice();
  d.displayHz = state.device.displayHz || 0;
  const info = state.glInfo || {};
  d.webglVersion = info.supported ? info.version : '';
  d.gpuVendor = info.supported ? info.vendor : '';
  d.gpuRenderer = info.supported ? info.renderer : '';
  d.webglHighp = info.supported ? !!info.highp : false;
  return d;
}

// ---------------------------------------------------------------------------
// Version metadata + engine
// ---------------------------------------------------------------------------

function embeddedRuntime() {
  const runtime = globalThis.__BLOODBENCH__;
  return runtime && typeof runtime === 'object' ? runtime : null;
}

async function loadVersionMeta() {
  const runtime = embeddedRuntime();
  let v = null;
  if (runtime && runtime.version && typeof runtime.version === 'object') {
    v = runtime.version;
  } else {
    try {
      const res = await fetch(VERSION_URL, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object') v = data;
      }
    } catch {
      // dev server without version.json
    }
  }
  if (!v) {
    v = {
      tag: 'current', version: 'current', protocol: PROTOCOL_VERSION, bloodVersion: 'unknown',
      siteRoot: './', path: './', isDev: true,
    };
  }
  state.version = v;
  const tag = v.tag || 'current';
  els.versionPill.textContent = tag;
  const ref = v.gitRef && v.gitRef !== tag ? ` / ref ${v.gitRef}` : '';
  els.versionPill.title = `Benchmark version ${tag}${ref}${v.commit ? ` / commit ${String(v.commit).slice(0, 12)}` : ''}${v.builtAt ? ` / built ${formatDate(v.builtAt)}` : ''}`;
  els.footVersion.textContent = `${tag} / protocol v${PROTOCOL_VERSION}`;
  document.title = `BloodBench ${tag} - browser benchmark in Blood`;

  if (runtime && runtime.manifest && Array.isArray(runtime.manifest.versions)) {
    state.manifest = runtime.manifest;
  } else {
    const base = v.siteRoot || './';
    try {
      const res = await fetch(new URL(`${base}versions.json`, location.href), { cache: 'no-store' });
      if (res.ok) {
        const m = await res.json();
        if (m && Array.isArray(m.versions)) state.manifest = m;
      }
    } catch {
      // no manifest yet
    }
  }
  renderVersions();
}

function loadEngine() {
  if (state.engine) return Promise.resolve(state.engine);
  if (state.enginePromise) return state.enginePromise;
  els.engineBanner.hidden = true;
  setRunButton('loading');
  const p = (async () => {
    try {
      const runtime = embeddedRuntime();
      const source = runtime && runtime.wasmBase64
        ? { base64: runtime.wasmBase64 }
        : WASM_URL;
      const engine = await loadWasmEngine(source);
      state.engine = engine;
      setRunButton('idle');
      updateGpuNote();
      return engine;
    } catch (err) {
      state.engine = null;
      showEngineError(err);
      setRunButton('error');
      return null;
    } finally {
      if (state.enginePromise === p) state.enginePromise = null;
    }
  })();
  state.enginePromise = p;
  return p;
}

function updateGpuNote() {
  // Reflect the built engine size in the GPU note tooltip if available.
  const note = els.testCards.querySelector('[data-gpu-ver]');
  if (note && state.glInfo?.supported) note.textContent = state.glInfo.version;
}

function showEngineError(err) {
  const msg = String((err && err.message) || err);
  els.engineBanner.hidden = false;
  els.engineBanner.innerHTML = `<span class="banner-icon" aria-hidden="true">!</span>
    <div class="banner-text"><strong>Benchmark engine failed to load</strong><span>${escapeHtml(msg)}</span></div>
    <button class="btn btn-ghost btn-sm" type="button" id="retryEngineBtn">Retry</button>`;
  const btn = document.getElementById('retryEngineBtn');
  if (btn) btn.addEventListener('click', () => loadEngine());
}

// ---------------------------------------------------------------------------
// Run button + status
// ---------------------------------------------------------------------------

function setRunButton(mode) {
  const btn = els.runBtn;
  btn.classList.toggle('is-running', mode === 'running');
  btn.classList.toggle('is-loading', mode === 'loading');
  btn.disabled = mode === 'loading' || mode === 'error';
  const labels = {
    idle: state.runs.length ? 'Run again' : 'Run benchmark',
    loading: 'Loading engine...',
    running: 'Cancel run',
    error: 'Engine offline',
  };
  els.runIcon.innerHTML = mode === 'running' ? STOP_ICON : PLAY_ICON;
  els.runLabel.textContent = labels[mode] || labels.idle;
  btn.setAttribute('aria-label', labels[mode] || labels.idle);
}

function setStatus(label, sub, frac) {
  els.runStatus.hidden = false;
  els.statusLabel.textContent = label;
  els.statusSub.textContent = sub || '';
  const pct = Math.max(0, Math.min(100, Math.round((Number.isFinite(frac) ? frac : 0) * 100)));
  els.progressFill.style.width = `${pct}%`;
  els.statusPct.textContent = `${pct}%`;
  els.runStatus.classList.toggle('is-running', state.running);
}

function hideStatusLater(label) {
  setTimeout(() => {
    if (!state.running && els.statusLabel.textContent === label) els.runStatus.hidden = true;
  }, 2600);
}

function updateReactorIdle() {
  if (state.running) return;
  const supported = !!(state.glInfo && state.glInfo.supported && state.gl);
  if (!supported) {
    els.reactorLabel.textContent = 'WEBGL REACTOR / UNAVAILABLE';
    els.reactorStat.textContent = '';
    return;
  }
  const last = state.runs[0];
  els.reactorLabel.textContent = 'WEBGL REACTOR / LIVE';
  if (last && last.scoring) {
    els.reactorStat.textContent = `LAST INDEX ${formatScore(last.scoring.score)} / ${last.scoring.tier?.name || ''}`;
  } else {
    els.reactorStat.textContent = '';
  }
}

function versionSnapshot() {
  const v = state.version || {};
  const meta = state.engine?.meta || {};
  return {
    tag: v.tag || 'current',
    version: v.version || v.tag || 'current',
    gitRef: v.gitRef || '',
    commit: v.commit || '',
    commitDate: v.commitDate || '',
    builtAt: v.builtAt || '',
    protocol: PROTOCOL_VERSION,
    appProtocol: v.protocol ?? null,
    bloodVersion: v.bloodVersion || 'unknown',
    wasmSha256: v.wasmSha256 || '',
    wasmBytes: meta.wasmBytes ?? v.wasmBytes ?? 0,
    memoryBytes: meta.memoryBytes ?? 0,
    dirty: !!v.dirty,
    isDev: !!v.isDev,
  };
}

// ---------------------------------------------------------------------------
// Benchmark run orchestration
// ---------------------------------------------------------------------------

async function startRun() {
  if (state.running || state.starting) return;
  state.starting = true;
  if (!state.engine) {
    const loaded = await loadEngine();
    if (!loaded) {
      state.starting = false;
      toast('Benchmark engine could not be loaded', 'error');
      return;
    }
  }
  await refreshDisplayHz();
  state.starting = false;
  const engine = state.engine;
  state.running = true;
  state.abort = new AbortController();
  const signal = state.abort.signal;
  const started = performance.now();
  state.results = {};
  resetCards();
  els.runStatus.hidden = true;
  setRunButton('running');
  if (state.gl) state.gl.setHold(true);
  els.reactorLabel.textContent = 'WEBGL REACTOR / STANDBY';
  els.reactorStat.textContent = '';
  setStatus('Warming up engine', 'Calibrating kernels / zeroing counters', 0);

  const completed = new Set();
  const refreshProgress = (label, sub) => setStatus(label, sub, completed.size / TOTAL_TESTS);

  const hooks = {
    onStart(key, def) {
      const row = getRow(key);
      if (row) {
        row.classList.remove('is-done', 'is-error');
        row.classList.add('is-running');
      }
      const card = getCard(def.area);
      if (card) card.classList.add('is-active');
      const metric = row?.querySelector('[data-test-metric]');
      const sub = row?.querySelector('[data-test-sub]');
      if (metric) metric.textContent = '...';
      if (sub) sub.textContent = 'warming up';
      refreshProgress(`Running ${def.name}`, `${AREA_BY_KEY[def.area]?.name || def.area} / calibrating iteration count`);
    },
    onSample(key, rate, index, total) {
      const def = TEST_BY_KEY[key];
      if (!def) return;
      const row = getRow(key);
      const metric = row?.querySelector('[data-test-metric]');
      const sub = row?.querySelector('[data-test-sub]');
      if (metric) metric.textContent = formatMetric(def, rate);
      if (sub) sub.textContent = total ? `sample ${index + 1} / ${total}` : `sample ${index + 1}`;
    },
    onDone(key, result, def) {
      completed.add(key);
      state.results[key] = result;
      setTestDone(key, def, result);
      updateArea(def.area);
      refreshProgress(`${def.name} complete`, `${formatMetric(def, result.value)} / score ${formatScore(1000 * (result.value / def.ref))}`);
    },
    onError(key, err, def) {
      completed.add(key);
      state.results[key] = { key, error: String((err && err.message) || err) };
      setTestError(key, err);
      updateArea(def.area);
      refreshProgress(`${def.name} failed`, String((err && err.message) || err));
    },
  };

  try {
    await runWasmTests(engine, hooks, { mobile: state.device.mobile, signal });
    if (signal.aborted) {
      const err = new Error('Benchmark cancelled');
      err.name = 'AbortError';
      throw err;
    }
    await runGpuTests(hooks, signal);

    const scoring = buildScoring(state.results);
    if (!(scoring.score > 0)) throw new Error('No benchmark test produced a valid result');

    const run = {
      id: makeId(),
      schema: SCHEMA_VERSION,
      protocol: PROTOCOL_VERSION,
      timestamp: new Date().toISOString(),
      durationMs: Math.round(performance.now() - started),
      version: versionSnapshot(),
      device: collectDevice(),
      results: state.results,
      scoring,
    };

    const saved = saveRun(run);
    state.runs = saved.runs;
    state.lastRun = run;
    state.running = false;
    state.abort = null;
    if (state.gl) state.gl.setHold(false);
    setRunButton('idle');
    els.lastReportBtn.hidden = false;
    setStatus('Run complete', `BloodBench Index ${formatScore(scoring.score)} / ${scoring.tier.name} tier`, 1);
    if (!saved.saved) toast('Run finished, but local history could not be saved (storage full or blocked)', 'error');
    renderHistory();
    updateReactorIdle();
    openReport(run);
  } catch (err) {
    state.running = false;
    state.abort = null;
    if (state.gl) state.gl.setHold(false);
    setRunButton('idle');
    clearRunningStates();
    if (isAbort(err)) {
      state.results = {};
      resetCards();
      setStatus('Run cancelled', 'Partial results were discarded', 0);
      updateReactorIdle();
      hideStatusLater('Run cancelled');
    } else {
      console.error(err);
      setStatus('Benchmark failed', String((err && err.message) || err), 0);
      updateReactorIdle();
      toast(`Benchmark failed: ${(err && err.message) || err}`, 'error');
    }
  }
}

async function runGpuTests(hooks, signal) {
  const gpuDefs = TESTS.filter((t) => t.area === 'gpu');
  const supported = !!(state.gl && state.glInfo && state.glInfo.supported);
  if (!supported) {
    const err = new Error(state.glInfo?.error || 'WebGL is not available in this browser');
    for (const def of gpuDefs) hooks.onError(def.key, err, def);
    return;
  }
  for (const def of gpuDefs) {
    hooks.onStart(def.key, def);
    els.reactorLabel.textContent = `WEBGL REACTOR / ${def.name.toUpperCase()}`;
    try {
      const result = await state.gl.benchmark(def.key === 'webgl' ? 'plasma' : def.key, {
        mobile: state.device.mobile,
        signal,
        onProgress: (key, rate, index) => {
          hooks.onSample(def.key, rate, index, null);
          els.reactorStat.textContent = formatMetric(def, rate);
        },
      });
      if (signal.aborted) {
        const err = new Error('Benchmark cancelled');
        err.name = 'AbortError';
        throw err;
      }
      result.key = def.key;
      state.results[def.key] = result;
      hooks.onDone(def.key, result, def);
      els.reactorLabel.textContent = 'WEBGL REACTOR / LIVE';
      els.reactorStat.textContent = `${formatMetric(def, result.value)} / ${formatScore(1000 * (result.value / def.ref))} pts`;
    } catch (err) {
      if (isAbort(err)) throw err;
      hooks.onError(def.key, err, def);
      els.reactorLabel.textContent = 'WEBGL REACTOR / ERROR';
      els.reactorStat.textContent = 'unavailable';
    }
  }
}

// ---------------------------------------------------------------------------
// Report modal
// ---------------------------------------------------------------------------

function currentReportRun() {
  if (state.activeRunId) {
    const found = state.runs.find((r) => r.id === state.activeRunId);
    if (found) return found;
    if (state.lastRun && state.lastRun.id === state.activeRunId) return state.lastRun;
  }
  return state.lastRun || state.runs[0] || null;
}

function openReport(run) {
  if (!run) return;
  state.activeRunId = run.id;
  state.lastRun = run;
  els.reportCardHost.innerHTML = reportCardHtml(run);
  els.reportCardHost.scrollTop = 0;
  const modal = els.reportModal;
  if (typeof modal.showModal === 'function') {
    if (!modal.open) modal.showModal();
  } else {
    modal.setAttribute('open', '');
  }
  document.documentElement.classList.add('modal-open');
}

function closeReport() {
  const modal = els.reportModal;
  if (typeof modal.close === 'function') {
    if (modal.open) modal.close();
  } else {
    modal.removeAttribute('open');
  }
  document.documentElement.classList.remove('modal-open');
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.width = '1px';
    ta.style.height = '1px';
    ta.style.opacity = '0';
    els.reportModal.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function bindModal() {
  els.closeModalBtn.addEventListener('click', closeReport);
  els.reportModal.addEventListener('close', () => document.documentElement.classList.remove('modal-open'));
  els.reportModal.addEventListener('cancel', () => document.documentElement.classList.remove('modal-open'));
  els.reportModal.addEventListener('click', (e) => {
    if (e.target !== els.reportModal) return;
    const r = els.reportModal.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (outside) closeReport();
  });
  els.downloadCardBtn.addEventListener('click', async () => {
    const run = currentReportRun();
    if (!run) return;
    try {
      await downloadReportCardPNG(run);
      toast('Report card PNG saved', 'success');
    } catch (err) {
      toast(`Could not build PNG: ${(err && err.message) || err}`, 'error');
    }
  });
  els.copyJsonBtn.addEventListener('click', async () => {
    const run = currentReportRun();
    if (!run) return;
    const ok = await copyText(JSON.stringify(run, null, 2));
    if (ok) toast('Run JSON copied to clipboard', 'success');
    else toast('Clipboard unavailable - use Export JSON in History', 'error');
  });
}

// ---------------------------------------------------------------------------
// History + compare
// ---------------------------------------------------------------------------

function updateHistoryBadge() {
  if (state.runs.length) {
    els.histCount.hidden = false;
    els.histCount.textContent = String(state.runs.length);
  } else {
    els.histCount.hidden = true;
  }
  els.exportBtn.disabled = state.runs.length === 0;
  els.clearBtn.disabled = state.runs.length === 0;
}

function runOptionLabel(run, index) {
  const tag = run.version?.tag || 'current';
  const score = resolveScoring(run).score;
  const plat = `${run.device?.platform || '?'}${run.device?.mobile ? ' mobile' : ''}`;
  return `#${state.runs.length - index} / ${tag} / ${formatScore(score)} pts / ${plat} / ${formatDate(run.timestamp, false)}`;
}

function renderHistory() {
  updateHistoryBadge();
  if (!state.runs.length) {
    els.historyEmpty.hidden = false;
    els.historyContent.hidden = true;
    els.historyList.innerHTML = '';
    els.baseSelect.innerHTML = '';
    els.candSelect.innerHTML = '';
    els.compareBody.innerHTML = '';
    return;
  }
  els.historyEmpty.hidden = true;
  els.historyContent.hidden = false;

  const prevBase = els.baseSelect.value;
  const prevCand = els.candSelect.value;
  const options = state.runs.map((r, i) => `<option value="${escapeHtml(r.id)}">${escapeHtml(runOptionLabel(r, i))}</option>`).join('');
  els.baseSelect.innerHTML = options;
  els.candSelect.innerHTML = options;

  const hasPrevCand = state.runs.some((r) => r.id === prevCand);
  let candId = hasPrevCand ? prevCand : state.runs[0].id;
  let baseId = state.runs.some((r) => r.id === prevBase) ? prevBase : '';
  // A new run arrived while only one existed (both selects showed the same run): switch the
  // comparison to previous newest (baseline) vs new newest (candidate).
  if (hasPrevCand && prevCand === prevBase) candId = state.runs[0].id;
  if (!baseId || baseId === candId) {
    const candRun = state.runs.find((r) => r.id === candId);
    const otherVersion = state.runs.find((r) => r.id !== candId && (r.version?.tag !== candRun?.version?.tag || r.protocol !== candRun?.protocol));
    const fallback = otherVersion || state.runs.find((r) => r.id !== candId) || candRun;
    baseId = fallback ? fallback.id : candId;
  }
  els.baseSelect.value = baseId;
  els.candSelect.value = candId;
  const two = state.runs.length >= 2;
  els.baseSelect.disabled = !two;
  els.candSelect.disabled = !two;

  renderCompare();
  renderHistoryList();
}

function pctDelta(baseValue, candValue) {
  if (!Number.isFinite(baseValue) || !Number.isFinite(candValue) || baseValue <= 0) return null;
  return ((candValue - baseValue) / baseValue) * 100;
}

function deltaHtml(pct) {
  if (pct === null) return '<span class="cmp-na">n/a</span>';
  if (Math.abs(pct) < 0.05) return '<span class="cmp-delta flat">0.0%</span>';
  const cls = pct > 0 ? 'up' : 'down';
  const sign = pct > 0 ? '+' : '';
  return `<span class="cmp-delta ${cls}">${sign}${pct.toFixed(1)}%</span>`;
}

function deviceWarningMessages(base, cand) {
  const warnings = [];
  const bd = base.device || {};
  const cd = cand.device || {};
  const bv = base.version || {};
  const cv = cand.version || {};
  const browserLabel = (d) => `${d.browser || 'Browser'}${d.browserVersion ? ` ${String(d.browserVersion).split('.')[0]}` : ''}`;
  const bits = [];
  if (browserLabel(bd) !== browserLabel(cd)) bits.push(`browser ${browserLabel(bd)} vs ${browserLabel(cd)}`);
  if ((bd.platform || '') !== (cd.platform || '') || !!bd.mobile !== !!cd.mobile) {
    bits.push(`platform ${formatDeviceLine(bd)} vs ${formatDeviceLine(cd)}`);
  }
  if ((bd.cores || 0) !== (cd.cores || 0)) bits.push(`CPU threads ${bd.cores || '?'} vs ${cd.cores || '?'}`);
  if ((bd.gpuRenderer || '') !== (cd.gpuRenderer || '')) {
    bits.push(`GPU ${bd.gpuRenderer || 'n/a'} vs ${cd.gpuRenderer || 'n/a'}`);
  }
  if (bd.screenW !== cd.screenW || bd.screenH !== cd.screenH || bd.dpr !== cd.dpr) {
    bits.push(`display ${screenLabel(bd)} vs ${screenLabel(cd)}`);
  }
  if (bits.length) {
    warnings.push(`Different environment: ${bits.map(escapeHtml).join('; ')}. Deltas mix hardware and software changes.`);
  }
  if ((bv.bloodVersion || '') !== (cv.bloodVersion || '')) {
    warnings.push(`Blood compiler mismatch: baseline used ${escapeHtml(bv.bloodVersion || 'unknown')}, candidate used ${escapeHtml(cv.bloodVersion || 'unknown')}. Code generation differences can change scores.`);
  }
  return warnings;
}

function renderCompare() {
  const base = state.runs.find((r) => r.id === els.baseSelect.value);
  const cand = state.runs.find((r) => r.id === els.candSelect.value);
  if (!base || !cand) {
    els.compareSub.textContent = 'Pick a baseline and a candidate.';
    els.compareBody.innerHTML = '<div class="compare-empty">No runs selected.</div>';
    return;
  }
  if (state.runs.length < 2) {
    els.compareSub.textContent = 'Run the benchmark again, or open an older tagged version and run it there.';
    els.compareBody.innerHTML = '<div class="compare-empty">Only one run in local history. A second run unlocks the side-by-side breakdown, including cross-version comparison.</div>';
    return;
  }
  if (base.id === cand.id) {
    els.compareSub.textContent = 'Same run selected on both sides.';
    els.compareBody.innerHTML = '<div class="compare-empty">Baseline and candidate are the same run. Pick a different run on one side to see deltas.</div>';
    return;
  }

  const bSc = resolveScoring(base);
  const cSc = resolveScoring(cand);
  const delta = cSc.score - bSc.score;
  const deltaPct = bSc.score > 0 ? (delta / bSc.score) * 100 : 0;
  const deltaCls = Math.abs(deltaPct) < 0.05 ? 'is-flat' : deltaPct > 0 ? 'is-up' : 'is-down';
  const deltaSign = delta > 0 ? '+' : '';
  const deltaText = Math.abs(delta) < 0.5
    ? 'no change'
    : `${deltaSign}${Math.round(delta).toLocaleString('en-US')} pts / ${deltaSign}${deltaPct.toFixed(1)}%`;

  els.compareSub.textContent = 'Deltas are candidate vs baseline. Higher is better.';

  const bAreas = bSc.defs.areas || [];
  const cAreas = cSc.defs.areas || [];
  const bTests = bSc.defs.tests || [];
  const cTests = cSc.defs.tests || [];
  const areaDefs = [...cAreas];
  for (const a of bAreas) if (!areaDefs.some((x) => x.key === a.key)) areaDefs.push(a);
  const testDefs = [...cTests];
  for (const t of bTests) if (!testDefs.some((x) => x.key === t.key)) testDefs.push(t);

  const areaRows = areaDefs.map((area) => {
    const bv = bSc.areas[area.key];
    const cv = cSc.areas[area.key];
    const hasB = Number.isFinite(bv);
    const hasC = Number.isFinite(cv);
    return `<tr class="cmp-area">
      <td><span class="cmp-metric-dot" style="background:${safeColor(area.color)}"></span>${escapeHtml(area.name)} <span class="cmp-raw" style="display:inline;margin-left:6px">${Math.round((area.weight || 0) * 100)}% weight</span></td>
      <td>${hasB ? formatScore(bv) : '<span class="cmp-na">n/a</span>'}</td>
      <td>${hasC ? formatScore(cv) : '<span class="cmp-na">n/a</span>'}</td>
      <td>${deltaHtml(hasB && hasC ? pctDelta(bv, cv) : null)}</td>
    </tr>`;
  }).join('');

  const testRows = testDefs.map((def) => {
    const bv = bSc.tests[def.key];
    const cv = cSc.tests[def.key];
    const hasB = Number.isFinite(bv);
    const hasC = Number.isFinite(cv);
    const bRaw = base.results?.[def.key]?.value;
    const cRaw = cand.results?.[def.key]?.value;
    const bRawOk = Number.isFinite(bRaw) && bRaw > 0 && !base.results?.[def.key]?.error;
    const cRawOk = Number.isFinite(cRaw) && cRaw > 0 && !cand.results?.[def.key]?.error;
    const color = safeColor(areaDefs.find((a) => a.key === def.area)?.color);
    return `<tr class="cmp-test">
      <td><span class="cmp-metric-dot" style="background:${color}"></span>${escapeHtml(def.name)}</td>
      <td>${hasB ? formatScore(bv) : '<span class="cmp-na">n/a</span>'}${hasB && bRawOk ? `<span class="cmp-raw">${escapeHtml(formatMetric(def, bRaw))}</span>` : ''}</td>
      <td>${hasC ? formatScore(cv) : '<span class="cmp-na">n/a</span>'}${hasC && cRawOk ? `<span class="cmp-raw">${escapeHtml(formatMetric(def, cRaw))}</span>` : ''}</td>
      <td>${deltaHtml(hasB && hasC ? pctDelta(bv, cv) : null)}</td>
    </tr>`;
  }).join('');

  const warnings = [];
  if (bSc.protocol !== cSc.protocol) {
    warnings.push(`Protocol mismatch: baseline ran under protocol v${escapeHtml(bSc.protocol)}, candidate under v${escapeHtml(cSc.protocol)}. Raw scores may not be directly comparable.`);
  }
  if (!bSc.complete || !cSc.complete) {
    const sides = [];
    if (!bSc.complete) sides.push('baseline');
    if (!cSc.complete) sides.push('candidate');
    warnings.push(`Incomplete run (${sides.join(' and ')}): missing or failed tests are penalized in the index and shown as n/a.`);
  }
  warnings.push(...deviceWarningMessages(base, cand));

  els.compareBody.innerHTML = `
    <div class="compare-summary">
      <div class="compare-side">
        <div class="compare-side-label">Baseline <span class="badge badge-version">${escapeHtml(base.version?.tag || 'current')}</span></div>
        <div class="compare-side-score">${formatScore(bSc.score)}</div>
        <div class="compare-side-meta">${escapeHtml(bSc.tier?.name || '')} / ${escapeHtml(formatDate(base.timestamp))}</div>
      </div>
      <div class="compare-arrow">
        <span class="compare-arrow-icon" aria-hidden="true">&#8594;</span>
        <span class="compare-delta ${deltaCls}">${deltaText}</span>
      </div>
      <div class="compare-side">
        <div class="compare-side-label">Candidate <span class="badge badge-version">${escapeHtml(cand.version?.tag || 'current')}</span></div>
        <div class="compare-side-score">${formatScore(cSc.score)}</div>
        <div class="compare-side-meta">${escapeHtml(cSc.tier?.name || '')} / ${escapeHtml(formatDate(cand.timestamp))}</div>
      </div>
    </div>
    ${warnings.map((w) => `<div class="compare-warn"><span aria-hidden="true">!</span><span>${w}</span></div>`).join('')}
    <div class="compare-table-wrap">
      <table class="compare-table">
        <thead>
          <tr><th scope="col">Metric</th><th scope="col">Baseline</th><th scope="col">Candidate</th><th scope="col">Delta</th></tr>
        </thead>
        <tbody>
          <tr class="cmp-section"><td colspan="4">Area scores</td></tr>
          ${areaRows}
          <tr class="cmp-section"><td colspan="4">Test scores</td></tr>
          ${testRows}
        </tbody>
      </table>
    </div>`;
}

function renderHistoryList() {
  els.historyList.innerHTML = state.runs.map((run) => {
    const sc = resolveScoring(run);
    const d = run.device || {};
    const resultList = Object.values(run.results || {});
    const passCount = resultList.filter((r) => r && !r.error && Number.isFinite(r.value) && r.value > 0).length;
    const total = sc.defs?.tests?.length || TOTAL_TESTS;
    const failed = Math.max(0, total - passCount);
    const deviceBits = [
      formatDeviceLine(d),
      screenLabel(d),
      d.gpuRenderer ? String(d.gpuRenderer) : '',
    ].filter(Boolean).join(' / ');
    return `<article class="run-card" data-id="${escapeHtml(run.id)}">
      <div class="run-main">
        <div class="run-top">
          <span class="badge badge-version">${escapeHtml(run.version?.tag || 'current')}</span>
          <span class="run-date">${escapeHtml(formatDate(run.timestamp))}</span>
          ${run.imported ? '<span class="run-imported">imported</span>' : ''}
        </div>
        <div class="run-device" title="${escapeHtml(deviceBits)}">${escapeHtml(deviceBits)}</div>
        <div class="run-tests">${passCount}/${total} tests passed${failed > 0 ? ` / ${failed} failed or missing` : ''} / protocol v${escapeHtml(sc.protocol ?? '?')}</div>
      </div>
      <div class="run-score">
        <div class="run-score-num">${formatScore(sc.score)}</div>
        <div class="run-tier">${escapeHtml(sc.tier?.name || '')}</div>
      </div>
      <div class="run-actions">
        <button class="btn btn-ghost btn-sm" type="button" data-action="report" data-id="${escapeHtml(run.id)}">Report</button>
        <button class="btn btn-ghost btn-sm btn-icon" type="button" data-action="delete" data-id="${escapeHtml(run.id)}" aria-label="Delete run from ${escapeHtml(formatDate(run.timestamp, false))}" title="Delete run">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>
        </button>
      </div>
    </article>`;
  }).join('');
}

function disarmClear() {
  state.clearArmed = false;
  clearTimeout(state.clearTimer);
  els.clearBtn.textContent = 'Clear all';
}

function bindHistory() {
  els.baseSelect.addEventListener('change', renderCompare);
  els.candSelect.addEventListener('change', renderCompare);

  els.lastReportBtn.addEventListener('click', () => {
    const run = state.runs[0];
    if (run) openReport(run);
  });

  els.historyList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.action === 'report') {
      const run = state.runs.find((r) => r.id === id);
      if (run) openReport(run);
    } else if (btn.dataset.action === 'delete') {
      disarmClear();
      const res = deleteRun(id);
      state.runs = res.runs;
      if (state.lastRun?.id === id) state.lastRun = null;
      if (state.activeRunId === id) state.activeRunId = null;
      els.lastReportBtn.hidden = state.runs.length === 0;
      renderHistory();
      updateReactorIdle();
      if (res.saved) toast('Run deleted');
      else toast('Run removed from view, but local storage could not be updated', 'error');
    }
  });

  els.exportBtn.addEventListener('click', () => {
    if (!state.runs.length) return;
    const text = exportRuns(state.runs);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bloodbench-runs-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(`Exported ${state.runs.length} run${state.runs.length === 1 ? '' : 's'}`, 'success');
  });

  els.importInput.addEventListener('change', async () => {
    const file = els.importInput.files && els.importInput.files[0];
    els.importInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { runs, added, saved } = importRuns(text);
      state.runs = runs;
      els.lastReportBtn.hidden = state.runs.length === 0;
      disarmClear();
      renderHistory();
      updateReactorIdle();
      if (!saved) toast('Runs imported for this view, but local storage could not save them', 'error');
      else if (added) toast(`Imported ${added} run${added === 1 ? '' : 's'}`, 'success');
      else toast('No new runs found in that file');
    } catch (err) {
      toast(`Import failed: ${(err && err.message) || err}`, 'error');
    }
  });

  els.clearBtn.addEventListener('click', () => {
    if (!state.runs.length) return;
    if (!state.clearArmed) {
      state.clearArmed = true;
      els.clearBtn.textContent = 'Click again to clear';
      clearTimeout(state.clearTimer);
      state.clearTimer = setTimeout(disarmClear, 3200);
      return;
    }
    disarmClear();
    const res = clearRuns();
    state.runs = res.runs;
    state.activeRunId = null;
    state.lastRun = null;
    els.lastReportBtn.hidden = true;
    renderHistory();
    updateReactorIdle();
    if (res.saved) toast('Local history cleared', 'success');
    else toast('History cleared for this view, but local storage could not be updated', 'error');
  });

  window.addEventListener('storage', (e) => {
    if (e.key && e.key !== STORAGE_KEY) return;
    state.runs = loadRuns();
    els.lastReportBtn.hidden = state.runs.length === 0;
    renderHistory();
    updateReactorIdle();
  });
}

// ---------------------------------------------------------------------------
// Versions view
// ---------------------------------------------------------------------------

function renderVersions() {
  if (!els.versionsList) return;
  const siteRoot = state.version?.siteRoot || './';
  const currentPath = state.version?.path || './';
  const currentTag = state.version?.tag || 'current';
  const curProtocol = PROTOCOL_VERSION;
  const hasManifest = Array.isArray(state.manifest?.versions) && state.manifest.versions.length > 0;
  const entries = hasManifest ? state.manifest.versions : [{
    tag: currentTag,
    path: currentPath,
    protocol: state.version?.protocol ?? PROTOCOL_VERSION,
    bloodVersion: state.version?.bloodVersion || 'unknown',
    builtAt: state.version?.builtAt || '',
    commit: state.version?.commit || '',
    gitRef: state.version?.gitRef || '',
    wasmBytes: state.version?.wasmBytes || 0,
    wasmSha256: state.version?.wasmSha256 || '',
    isDev: state.version?.isDev,
    current: true,
  }];
  const latestTag = state.manifest?.latest || entries[0]?.tag;
  const isFile = location.protocol === 'file:';

  const cards = entries.map((entry) => {
    const entryPath = entry.path || './';
    const isCurrent = entry.current || (entry.tag === currentTag && (entryPath === currentPath || entryPath === './'));
    let href = `${siteRoot}${entryPath}`;
    if (isFile && href.endsWith('/')) href += 'index.html';
    const proto = entry.protocol ?? '?';
    const protoDiff = Number(entry.protocol) !== curProtocol;
    const sha = entry.wasmSha256 ? String(entry.wasmSha256) : '';
    const engine = entry.wasmBytes
      ? `${formatBytes(entry.wasmBytes)}${sha ? ` / ${sha.slice(0, 8)}` : ''}`
      : 'n/a';
    const ref = entry.gitRef && entry.gitRef !== entry.tag ? String(entry.gitRef) : '';
    return `<article class="version-card${isCurrent ? ' is-current' : ''}">
      <header class="version-head">
        <div class="version-tag">${escapeHtml(entry.tag || 'current')}${entry.tag === latestTag ? '<span class="version-latest">latest</span>' : ''}</div>
        ${isCurrent ? '<span class="version-current">current</span>' : `<a class="btn btn-ghost btn-sm" href="${escapeHtml(href)}">Open</a>`}
      </header>
      <div class="version-badges">
        <span class="badge">protocol v${escapeHtml(proto)}</span>
        <span class="badge badge-blood">blood ${escapeHtml(entry.bloodVersion || '?')}</span>
        ${entry.isDev ? '<span class="badge badge-dev">dev build</span>' : ''}
      </div>
      <div class="version-meta">
        <span>Built</span><span>${escapeHtml(entry.builtAt ? formatDate(entry.builtAt) : 'unknown')}</span>
        <span>Source</span><span title="${escapeHtml(entry.gitRef || '')}">${escapeHtml(ref || 'tagged snapshot')}</span>
        <span>Commit</span><span title="${escapeHtml(entry.commit || '')}">${escapeHtml(entry.commit ? String(entry.commit).slice(0, 10) : 'n/a')}</span>
        <span>Engine</span><span title="${escapeHtml(sha)}">${escapeHtml(engine)}</span>
      </div>
      ${protoDiff ? `<div class="version-warn">Protocol v${escapeHtml(proto)} differs from this app (v${curProtocol}). Scores still render from each run's own snapshot; comparisons show a protocol warning.</div>` : ''}
    </article>`;
  }).join('');

  const note = hasManifest
    ? ''
    : '<p class="version-note">No versions.json manifest found. Run <code>node scripts/build.mjs</code> to compile the engine and build the version shelf.</p>';
  els.versionsList.innerHTML = cards + (note ? `<div class="version-card">${note}</div>` : '');
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

const TAB_NAMES = ['bench', 'history', 'versions'];

function tabFromHash() {
  const h = (location.hash || '').replace(/^#/, '');
  return TAB_NAMES.includes(h) ? h : 'bench';
}

function showTab(name, push) {
  if (!TAB_NAMES.includes(name)) name = 'bench';
  const changed = state.activeTab !== name;
  state.activeTab = name;
  for (const btn of document.querySelectorAll('.tab')) {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  for (const view of document.querySelectorAll('.view')) {
    view.classList.toggle('is-active', view.id === `view-${name}`);
  }
  if (push) {
    const wantHash = name === 'bench' ? '' : `#${name}`;
    if (location.hash !== wantHash) {
      const url = `${location.pathname}${location.search}${wantHash}`;
      try {
        history.pushState({ tab: name }, '', url);
      } catch {
        if (wantHash) location.hash = wantHash.slice(1);
      }
    }
  }
  if (name === 'history') renderHistory();
  if (name === 'versions') renderVersions();
  if (changed && (push || state.navReady)) window.scrollTo(0, 0);
  state.navReady = true;
}

function bindNav() {
  for (const btn of document.querySelectorAll('[data-tab]')) {
    btn.addEventListener('click', () => showTab(btn.dataset.tab, true));
  }
  for (const a of document.querySelectorAll('[data-goto]')) {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      showTab(a.dataset.goto, true);
    });
  }
  window.addEventListener('popstate', () => showTab(tabFromHash(), false));
  window.addEventListener('hashchange', () => showTab(tabFromHash(), false));
  showTab(tabFromHash(), false);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function bindRunControls() {
  els.runBtn.addEventListener('click', () => {
    if (state.running) {
      if (state.abort) state.abort.abort();
      return;
    }
    startRun();
  });
}

function boot() {
  bindNav();
  state.glInfo = setupGL();
  buildCards();
  renderDeviceChips();
  bindRunControls();
  bindHistory();
  bindModal();
  els.lastReportBtn.hidden = state.runs.length === 0;
  renderHistory();
  renderVersions();
  updateReactorIdle();
  setRunButton('idle');
  loadVersionMeta();
  refreshDisplayHz();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !state.device.displayHz) refreshDisplayHz();
  });
}

boot();
