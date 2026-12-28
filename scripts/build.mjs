#!/usr/bin/env node
// Build BloodBench.
//
// 1. Compiles the working tree (src/bench.blood) with Blood to dist/bloodbench.wasm and
//    copies web/ into dist/ as the root app.
// 2. For every git tag matching v*, extracts the tagged snapshot with `git archive`,
//    compiles its Blood engine with the same toolchain and publishes a self-contained
//    app at dist/versions/<tag>/ (its own UI, wasm and version.json).
// 3. Writes dist/versions.json, the manifest used by the Versions view and by every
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WEB = path.join(ROOT, 'web');
const TAG_RE = /^v[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const EXCLUDE_WEB = new Set(['version.json', 'bloodbench.wasm']);
const ROOT_ONLY = process.argv.includes('--root-only');

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function findBlood() {
  const homeBin = path.join(homedir(), '.blood', 'bin');
  const envPath = process.env.PATH || '';
  const candidates = [process.env.BLOOD_BIN, path.join(homeBin, 'blood'), 'blood'].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['--version'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${homeBin}:${envPath}` },
    });
    if (res.status !== 0) continue;
    const raw = `${res.stdout || res.stderr || ''}`.trim().split('\n')[0] || 'unknown';
    const match = raw.match(/blood\s+([0-9][^\s]*)/i);
    return { bin, homeBin, raw, version: match ? match[1] : raw };
  }
  throw new Error('blood CLI not found. Install it from https://github.com/anomalyco/blood or set BLOOD_BIN.');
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
  const wasm = compileWasm(blood, ROOT, path.join(work, 'bloodbench.wasm'));

  const commit = gitOut(['rev-parse', '--short=12', 'HEAD']);
  const commitFull = gitOut(['rev-parse', 'HEAD']);
  const commitDate = gitOut(['show', '-s', '--format=%cI', 'HEAD']);
  const exactTag = gitOut(['describe', '--tags', '--exact-match', '--match', 'v*', 'HEAD']);
  const dirty = gitOut(['status', '--porcelain']).length > 0;
  const describe = gitOut(['describe', '--tags', '--always', '--dirty', '--match', 'v*', 'HEAD']) || 'dev';
  const cleanTag = exactTag && !dirty ? exactTag : '';
  let tag = cleanTag || describe;
  if (dirty && !/-dirty$/.test(tag)) tag += '-dirty';
  if (!commit) tag = 'dev';
  const isDev = !cleanTag;
  const protocol = readProtocolVersion(WEB);

  const version = {
    schema: 1,
    tag,
    version: tag.replace(/^v/, ''),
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
  log(`  root   ${tag}${isDev ? ' (dev)' : ''} -> dist/ (wasm ${wasm.bytes.toLocaleString('en-US')} bytes, protocol v${protocol})`);
  return {
    tag,
    version: version.version,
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
  };
}

function buildTag(blood, tag, work) {
  const buildTime = new Date().toISOString();
  const snapshot = mkdtempSync(path.join(tmpdir(), 'bloodbench-tag-'));
  const wasmTmp = mkdtempSync(path.join(tmpdir(), 'bloodbench-wasm-'));
  try {
    extractTag(tag, snapshot);
    for (const req of ['package.blood', 'src/bench.blood', 'web/index.html', 'web/js/protocol.js']) {
      if (!existsSync(path.join(snapshot, req))) {
        throw new Error(`Tag ${tag} is missing ${req}`);
      }
    }
    const wasm = compileWasm(blood, snapshot, path.join(wasmTmp, 'bloodbench.wasm'));
    const outDir = path.join(work, 'versions', tag);
    mkdirSync(outDir, { recursive: true });
    copyWeb(path.join(snapshot, 'web'), outDir);
    writeFileSync(path.join(outDir, 'bloodbench.wasm'), readFileSync(path.join(wasmTmp, 'bloodbench.wasm')));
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
    };
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
    rmSync(wasmTmp, { recursive: true, force: true });
  }
}

function main() {
  const started = Date.now();
  log(`BloodBench build (${ROOT})`);
  const blood = findBlood();
  log(`  blood  ${blood.version} (${blood.bin})`);

  const work = mkdtempSync(path.join(ROOT, '.dist-tmp-'));
  try {
    const rootEntry = buildRoot(blood, work);

    let tagEntries = [];
    if (!ROOT_ONLY) {
      const tags = gitOut(['tag', '--list', 'v*', '--sort=-v:refname'])
        .split('\n')
        .map((t) => t.trim())
        .filter((t) => t && TAG_RE.test(t));
      for (const tag of tags) {
        try {
          tagEntries.push(buildTag(blood, tag, work));
        } catch (err) {
          throw new Error(`Building tag ${tag} failed: ${err.message}`);
        }
      }
    }

    // When HEAD is exactly a clean tag, the root build already represents that tag: keep
    // the shelf entry list free of duplicates (the versions/<tag>/ copy still exists on disk).
    const shelf = [rootEntry, ...tagEntries.filter((e) => !(e.tag === rootEntry.tag && !rootEntry.isDev))];
    const manifest = {
      schema: 1,
      generatedAt: new Date().toISOString(),
      latest: rootEntry.tag,
      current: { tag: rootEntry.tag, path: rootEntry.path, protocol: rootEntry.protocol },
      versions: shelf,
    };
    writeFileSync(path.join(work, 'versions.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(path.join(work, '.nojekyll'), '');
    chmodSync(work, 0o755);

    rmSync(DIST, { recursive: true, force: true });
    renameSync(work, DIST);
    log(`  shelf  ${shelf.length} version${shelf.length === 1 ? '' : 's'} in versions.json (${tagEntries.length} tagged snapshot${tagEntries.length === 1 ? '' : 's'} built)`);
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
