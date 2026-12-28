#!/usr/bin/env node
// Build BloodBench.
//
// 1. Compiles the working tree (src/bench.blood) with Blood to dist/bloodbench.wasm and
//    copies web/ into dist/ as the "current" app (no git tag required).
// 2. For every git tag matching v*, extracts the tagged snapshot with `git archive`,
//    compiles its Blood engine with the same toolchain and publishes a self-contained
//    app at dist/versions/<tag>/ (its own UI, wasm and version.json).
// 3. Bundles each app into a classic bundle.js with the wasm engine, version metadata
//    and versions manifest embedded, so dist/index.html also runs straight from file://.
// 4. Writes dist/versions.json, the manifest used by the Versions view and by every
//    tagged app to link to sibling versions.
//
// Flags: --root-only (skip tag builds, useful for a quick local check).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { bundleWeb, prepareIndexHtml } from './bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WEB = path.join(ROOT, 'web');
const TAG_RE = /^v[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const EXCLUDE_WEB = new Set(['version.json', 'bloodbench.wasm', 'bundle.js']);
const ROOT_ONLY = process.argv.includes('--root-only');
const MIN_BLOOD_VERSION = '0.0.25';

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function versionAtLeast(version, minimum) {
  const parse = (text) => String(text).split(/[^0-9]+/).filter(Boolean).map(Number);
  const have = parse(version);
  const need = parse(minimum);
  if (!have.length) return false;
  for (let i = 0; i < Math.max(have.length, need.length); i++) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

function findBlood() {
  const homeBin = path.join(homedir(), '.blood', 'bin');
  const envPath = process.env.PATH || '';
  const candidates = [process.env.BLOOD_BIN, 'blood', path.join(homeBin, 'blood')].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['--version'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${homeBin}:${envPath}` },
    });
    if (res.status !== 0) continue;
    const raw = `${res.stdout || res.stderr || ''}`.trim().split('\n')[0] || 'unknown';
    const match = raw.match(/blood\s+([0-9][^\s]*)/i);
    const version = match ? match[1] : raw;
    if (!versionAtLeast(version, MIN_BLOOD_VERSION)) {
      throw new Error(`Blood ${version} is too old; need ${MIN_BLOOD_VERSION} or newer (${bin}).`);
    }
    return { bin, homeBin, raw, version };
  }
  throw new Error('blood CLI not found on PATH or in ~/.blood/bin. Install it from https://github.com/anomalyco/blood or set BLOOD_BIN.');
}

function gitOut(args, fallback = '') {
  const res = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (res.status !== 0) return fallback;
  return (res.stdout || '').trim();
}

function readProtocolVersion(webDir) {
  const file = path.join(webDir, 'js', 'protocol.js');
  const text = readFileSync(file, 'utf8');
  const match = text.match(/export const PROTOCOL_VERSION\s*=\s*(\d+)/);
  if (!match) throw new Error(`Could not read PROTOCOL_VERSION from ${file}`);
  return Number(match[1]);
}

function copyWeb(srcWeb, destDir) {
  cpSync(srcWeb, destDir, {
    recursive: true,
    filter: (src) => !EXCLUDE_WEB.has(path.basename(src)),
  });
}

function compileWasm(blood, sourceDir, outFile) {
  const res = spawnSync(
    blood.bin,
    ['build', 'bloodbench.bench.root', '--release', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '-o', outFile],
    {
      cwd: sourceDir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${blood.homeBin}:${process.env.PATH || ''}` },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (res.error) throw new Error(`Failed to run blood: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`Blood build failed in ${sourceDir}\n${res.stdout || ''}${res.stderr || ''}`);
  }
  const bytes = readFileSync(outFile);
  return {
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function extractTag(tag, dest) {
  const archive = spawnSync('git', ['archive', '--format=tar', tag], {
    cwd: ROOT,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (archive.status !== 0) {
    throw new Error(`git archive ${tag} failed: ${String(archive.stderr || '').trim()}`);
  }
  const untar = spawnSync('tar', ['-x', '-C', dest], { input: archive.stdout });
  if (untar.status !== 0) {
    throw new Error(`Could not extract ${tag}: ${String(untar.stderr || '').trim()}`);
  }
}

function buildRoot(blood, work) {
  const buildTime = new Date().toISOString();
  copyWeb(WEB, work);
  const wasmPath = path.join(work, 'bloodbench.wasm');
  const wasm = compileWasm(blood, ROOT, wasmPath);

  const commit = gitOut(['rev-parse', '--short=12', 'HEAD']);
  const commitFull = gitOut(['rev-parse', 'HEAD']);
  const commitDate = gitOut(['show', '-s', '--format=%cI', 'HEAD']);
  const exactTag = gitOut(['describe', '--tags', '--exact-match', '--match', 'v*', 'HEAD']);
  const dirty = gitOut(['status', '--porcelain']).length > 0;
  const describe = gitOut(['describe', '--tags', '--always', '--dirty', '--match', 'v*'], 'untagged') || 'untagged';
  const cleanTag = exactTag && !dirty ? exactTag : '';
  let gitRef = cleanTag || describe || 'untagged';
  if (commit && dirty && !/-dirty$/.test(gitRef)) gitRef += '-dirty';
  if (!commit) gitRef = 'untagged';
  const isDev = !cleanTag;
  const protocol = readProtocolVersion(WEB);

  const version = {
    schema: 1,
    tag: 'current',
    version: 'current',
    gitRef,
    commit: commit || '',
    commitFull: commitFull || '',
    commitDate: commitDate || '',
    builtAt: buildTime,
    protocol,
    bloodVersion: blood.version,
    wasmSha256: wasm.sha256,
    wasmBytes: wasm.bytes,
    siteRoot: './',
    path: './',
    isDev,
    dirty,
    builtBy: 'scripts/build.mjs',
  };
  writeFileSync(path.join(work, 'version.json'), `${JSON.stringify(version, null, 2)}\n`);
  log(`  root   current (${gitRef}) -> dist/ (wasm ${wasm.bytes.toLocaleString('en-US')} bytes, protocol v${protocol})`);
  return {
    appDir: work,
    version,
    wasmPath,
    entry: {
      tag: 'current',
      version: 'current',
      gitRef,
      path: './',
      protocol,
      commit: version.commit,
      commitDate: version.commitDate,
      builtAt: buildTime,
      bloodVersion: blood.version,
      wasmBytes: wasm.bytes,
      wasmSha256: wasm.sha256,
      isDev,
      dirty,
    },
  };
}

function buildTag(blood, tag, work) {
  const buildTime = new Date().toISOString();
  const snapshot = mkdtempSync(path.join(tmpdir(), 'bloodbench-tag-'));
  try {
    extractTag(tag, snapshot);
    for (const req of ['package.blood', 'src/bench.blood', 'web/index.html', 'web/js/protocol.js']) {
      if (!existsSync(path.join(snapshot, req))) {
        throw new Error(`Tag ${tag} is missing ${req}`);
      }
    }
    const outDir = path.join(work, 'versions', tag);
    mkdirSync(outDir, { recursive: true });
    copyWeb(path.join(snapshot, 'web'), outDir);
    const wasmPath = path.join(outDir, 'bloodbench.wasm');
    const wasm = compileWasm(blood, snapshot, wasmPath);
    const protocol = readProtocolVersion(path.join(snapshot, 'web'));
    const commit = gitOut(['rev-parse', '--short=12', `${tag}^{commit}`]);
    const commitFull = gitOut(['rev-parse', `${tag}^{commit}`]);
    const commitDate = gitOut(['show', '-s', '--format=%cI', `${tag}^{commit}`]);
    const version = {
      schema: 1,
      tag,
      version: tag.replace(/^v/, ''),
      commit,
      commitFull,
      commitDate,
      builtAt: buildTime,
      protocol,
      bloodVersion: blood.version,
      wasmSha256: wasm.sha256,
      wasmBytes: wasm.bytes,
      siteRoot: '../../',
      path: `versions/${tag}/`,
      isDev: false,
      dirty: false,
      builtBy: 'scripts/build.mjs',
    };
    writeFileSync(path.join(outDir, 'version.json'), `${JSON.stringify(version, null, 2)}\n`);
    log(`  tag    ${tag} -> dist/versions/${tag}/ (wasm ${wasm.bytes.toLocaleString('en-US')} bytes, protocol v${protocol})`);
    return {
      appDir: outDir,
      version,
      wasmPath,
      entry: {
        tag,
        version: version.version,
        path: version.path,
        protocol,
        commit,
        commitDate,
        builtAt: buildTime,
        bloodVersion: blood.version,
        wasmBytes: wasm.bytes,
        wasmSha256: wasm.sha256,
        isDev: false,
        dirty: false,
      },
    };
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

function finalizeApp(app, manifest) {
  const wasmBytes = readFileSync(app.wasmPath);
  const bundle = bundleWeb({
    webDir: app.appDir,
    wasmBytes,
    version: app.version,
    manifest,
  });
  writeFileSync(path.join(app.appDir, 'bundle.js'), bundle);
  const indexPath = path.join(app.appDir, 'index.html');
  const html = readFileSync(indexPath, 'utf8');
  writeFileSync(indexPath, prepareIndexHtml(html));
}

function main() {
  const started = Date.now();
  log(`BloodBench build (${ROOT})`);
  const blood = findBlood();
  log(`  blood  ${blood.version} (${blood.bin})`);

  const work = mkdtempSync(path.join(ROOT, '.dist-tmp-'));
  try {
    const rootApp = buildRoot(blood, work);

    const tagApps = [];
    if (!ROOT_ONLY) {
      const tags = gitOut(['tag', '--list', 'v*', '--sort=-v:refname'])
        .split('\n')
        .map((t) => t.trim())
        .filter((t) => t && TAG_RE.test(t));
      for (const tag of tags) {
        try {
          tagApps.push(buildTag(blood, tag, work));
        } catch (err) {
          throw new Error(`Building tag ${tag} failed: ${err.message}`);
        }
      }
    }

    // Current is always first and always exists, even without any git tag. Tagged snapshots
    // follow in version order. latest points at the newest tag, or current when untagged.
    const apps = [rootApp, ...tagApps];
    const manifest = {
      schema: 1,
      generatedAt: new Date().toISOString(),
      latest: tagApps.length ? tagApps[0].entry.tag : 'current',
      current: { tag: 'current', path: './', protocol: rootApp.entry.protocol },
      versions: apps.map((app) => app.entry),
    };

    for (const app of apps) finalizeApp(app, manifest);
    writeFileSync(path.join(work, 'versions.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(path.join(work, '.nojekyll'), '');
    chmodSync(work, 0o755);

    const backup = path.join(ROOT, `.dist-old-${process.pid}`);
    let hadOld = false;
    if (existsSync(DIST)) {
      rmSync(backup, { recursive: true, force: true });
      renameSync(DIST, backup);
      hadOld = true;
    }
    try {
      renameSync(work, DIST);
    } catch (err) {
      if (hadOld) renameSync(backup, DIST);
      throw err;
    }
    if (hadOld) rmSync(backup, { recursive: true, force: true });
    log(`  shelf  ${manifest.versions.length} version${manifest.versions.length === 1 ? '' : 's'} in versions.json (current + ${tagApps.length} tagged snapshot${tagApps.length === 1 ? '' : 's'})`);
    log(`  done   ${((Date.now() - started) / 1000).toFixed(1)}s -> ${path.relative(process.cwd(), DIST) || 'dist'}`);
  } catch (err) {
    rmSync(work, { recursive: true, force: true });
    throw err;
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`build failed: ${err.message}\n`);
  process.exit(1);
}
