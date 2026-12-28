// Local history persistence for BloodBench runs. All versions of the site are served from
// the same origin, so runs recorded in an older tagged version show up in the current one.

const STORAGE_KEY = 'bloodbench.runs.v1';
const MAX_RUNS = 60;

function safeParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function loadRuns() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const list = safeParse(raw, []);
    if (!Array.isArray(list)) return [];
    return list.filter((r) => r && typeof r === 'object' && typeof r.id === 'string');
  } catch {
    return [];
  }
}

function writeRuns(runs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(runs.slice(0, MAX_RUNS)));
    return true;
  } catch {
    return false;
  }
}

export function saveRun(run) {
  const runs = loadRuns();
  const next = [run, ...runs.filter((r) => r.id !== run.id)];
  writeRuns(next);
  return next;
}

export function deleteRun(id) {
  const runs = loadRuns().filter((r) => r.id !== id);
  writeRuns(runs);
  return runs;
}

export function clearRuns() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
  return [];
}

export function isValidRun(run) {
  if (!run || typeof run !== 'object') return false;
  const hasScore = Number.isFinite(run.score) || (run.scoring && Number.isFinite(run.scoring.score));
  return (
    typeof run.id === 'string' &&
    hasScore &&
    run.results &&
    typeof run.results === 'object' &&
    run.version &&
    typeof run.version === 'object'
  );
}

export function exportRuns(runs) {
  return JSON.stringify(
    {
      app: 'bloodbench',
      exportedAt: new Date().toISOString(),
      runs: runs.map((r) => ({ ...r, imported: true })),
    },
    null,
    2,
  );
}

/** Merge a previously exported JSON payload into local history. Returns { runs, added }. */
export function importRuns(text) {
  const data = safeParse(text, null);
  if (!data) throw new Error('Not valid JSON');
  let incoming = null;
  if (Array.isArray(data)) incoming = data;
  else if (Array.isArray(data.runs)) incoming = data.runs;
  else if (data.run && typeof data.run === 'object') incoming = [data.run];
  else if (typeof data.id === 'string' && data.results) incoming = [data];
  if (!incoming) throw new Error('No runs found in that JSON');
  const valid = incoming.filter(isValidRun).map((r) => ({ ...r, imported: true }));
  if (!valid.length) throw new Error('No valid BloodBench runs found');
  const existing = loadRuns();
  const have = new Set(existing.map((r) => r.id));
  const merged = [...existing];
  let added = 0;
  for (const run of valid) {
    if (have.has(run.id)) continue;
    merged.push(run);
    have.add(run.id);
    added += 1;
  }
  merged.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  writeRuns(merged);
  return { runs: loadRuns(), added };
}
