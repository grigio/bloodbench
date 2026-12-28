// Local history persistence for BloodBench runs. All versions of the site are served from
// the same origin, so runs recorded in an older tagged version show up in the current one.

export const STORAGE_KEY = 'bloodbench.runs.v1';
const MAX_RUNS = 60;

function safeParse(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sortRuns(runs) {
  return [...runs].sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
}

export function loadRuns() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const list = safeParse(raw, []);
    if (!Array.isArray(list)) return [];
    return sortRuns(list.filter(isValidRun));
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
  const next = sortRuns([run, ...runs.filter((r) => r.id !== run.id)]);
  const saved = writeRuns(next);
  return { runs: next, saved };
}

export function deleteRun(id) {
  const runs = loadRuns().filter((r) => r.id !== id);
  const saved = writeRuns(runs);
  return { runs, saved };
}

export function clearRuns() {
  let saved = true;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    saved = false;
  }
  return { runs: [], saved };
}

export function isValidRun(run) {
  if (!isPlainObject(run)) return false;
  const hasScore = Number.isFinite(run.score) ||
    (isPlainObject(run.scoring) && Number.isFinite(run.scoring.score));
  return (
    typeof run.id === 'string' &&
    run.id.length > 0 &&
    hasScore &&
    isPlainObject(run.results) &&
    isPlainObject(run.version)
  );
}

export function exportRuns(runs) {
  return JSON.stringify(
    {
      app: 'bloodbench',
      exportedAt: new Date().toISOString(),
      runs: runs.map((run) => {
        const copy = { ...run };
        delete copy.imported;
        return copy;
      }),
    },
    null,
    2,
  );
}

/** Merge a previously exported JSON payload into local history. Returns { runs, added, saved }. */
export function importRuns(text) {
  const data = safeParse(text, null);
  if (!data) throw new Error('Not valid JSON');
  let incoming = null;
  if (Array.isArray(data)) incoming = data;
  else if (Array.isArray(data.runs)) incoming = data.runs;
  else if (isPlainObject(data.run)) incoming = [data.run];
  else if (typeof data.id === 'string' && isPlainObject(data.results)) incoming = [data];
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
  const sorted = sortRuns(merged);
  const saved = writeRuns(sorted);
  return { runs: saved ? loadRuns() : sorted, added, saved };
}
