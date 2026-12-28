#!/usr/bin/env node
// Minimal static server for dist/. No dependencies.
// Usage: node scripts/serve.mjs [--port 4173] [--host 127.0.0.1]

import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

function parseArgs(argv) {
  const out = { port: Number(process.env.PORT || 4173), host: process.env.HOST || '127.0.0.1' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') out.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) out.port = Number(a.slice(7));
    else if (a === '--host') out.host = argv[++i];
    else if (a.startsWith('--host=')) out.host = a.slice(7);
    else if (/^\d+$/.test(a)) out.port = Number(a);
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) {
    throw new Error(`Invalid port: ${out.port}`);
  }
  return out;
}

if (!existsSync(path.join(ROOT, 'index.html'))) {
  process.stderr.write(`dist/index.html not found. Run "node scripts/build.mjs" first.\n`);
  process.exit(1);
}

const args = parseArgs(process.argv.slice(2));

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

function serveFile(req, res, file, stat) {
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
  };
  if (ext === '.wasm') headers['Cross-Origin-Resource-Policy'] = 'same-origin';
  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  const stream = createReadStream(file);
  stream.on('error', () => {
    res.destroy();
  });
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
      return;
    }
    const parsed = new URL(req.url || '/', 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      send(res, 400, 'Bad request');
      return;
    }
    if (pathname.includes('\0')) {
      send(res, 400, 'Bad request');
      return;
    }
    const resolved = path.resolve(ROOT, `.${pathname}`);
    if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) {
      send(res, 403, 'Forbidden');
      return;
    }
    if (!existsSync(resolved)) {
      send(res, 404, 'Not found');
      return;
    }
    const stat = statSync(resolved);
    if (stat.isDirectory()) {
      if (!pathname.endsWith('/')) {
        const query = parsed.search || '';
        send(res, 301, '', { Location: `${parsed.pathname}/${query}` });
        return;
      }
      const index = path.join(resolved, 'index.html');
      if (!existsSync(index)) {
        send(res, 404, 'Not found');
        return;
      }
      serveFile(req, res, index, statSync(index));
      return;
    }
    serveFile(req, res, resolved, stat);
  } catch (err) {
    send(res, 500, `Server error: ${err.message || err}`);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    process.stderr.write(`Port ${args.port} is already in use. Try: node scripts/serve.mjs --port 4174\n`);
  } else {
    process.stderr.write(`Server error: ${err.message}\n`);
  }
  process.exit(1);
});

server.listen(args.port, args.host, () => {
  process.stdout.write(`BloodBench serving dist/ at http://${args.host}:${args.port}/\n`);
  process.stdout.write('Press Ctrl+C to stop.\n');
});
