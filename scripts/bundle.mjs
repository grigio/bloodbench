// Tiny zero-dependency bundler for the BloodBench browser app.
//
// Source modules in web/js stay plain ES modules so Node tests can import them directly.
// Browsers get one classic script (bundle.js) with the module graph wrapped in a registry,
// plus the compiled wasm, version metadata and versions manifest embedded. A classic script
// with embedded data works from file:// without CORS, fetch or a web server, and also works
// unchanged over HTTP.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const IMPORT_RE = /^import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm;
const SIDE_EFFECT_IMPORT_RE = /^import\s*['"]([^'"]+)['"];?[ \t]*$/gm;
const EXPORT_DECL_RE = /^export\s+(?:(?:async\s+)?function\s*\*?\s*|class\s+|const\s+|let\s+|var\s+)([A-Za-z_$][\w$]*)/gm;
const EXPORT_BRACE_RE = /^export\s*\{([\s\S]*?)\};?[ \t]*$/gm;
const EXPORT_PREFIX_RE = /^export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm;

function parseBindings(body) {
  return body
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (!m) throw new Error(`Unsupported import/export binding: ${part}`);
      return m[2] ? `${m[1]}: ${m[2]}` : m[1];
    });
}

function parseExportNames(body) {
  return body
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (!m) throw new Error(`Unsupported export binding: ${part}`);
      return { local: m[1], exported: m[2] || m[1] };
    });
}

function moduleId(webDir, file) {
  return path.relative(webDir, file).split(path.sep).join('/');
}

function resolveImport(webDir, fromFile, spec) {
  if (!spec.startsWith('.')) throw new Error(`Only relative imports are supported: ${spec}`);
  const target = path.resolve(path.dirname(fromFile), spec);
  const rel = path.relative(webDir, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Import escapes web directory: ${spec} from ${fromFile}`);
  }
  return rel.split(path.sep).join('/');
}

function collectModules(webDir, entryId) {
  const modules = new Map();
  const visiting = new Set();

  function load(id) {
    if (modules.has(id)) return;
    if (visiting.has(id)) throw new Error(`Circular import involving ${id}`);
    visiting.add(id);
    const file = path.join(webDir, id);
    let code = readFileSync(file, 'utf8');
    const deps = [];

    code = code.replace(IMPORT_RE, (match, body, spec) => {
      const depId = resolveImport(webDir, file, spec);
      deps.push(depId);
      const bindings = parseBindings(body).join(', ');
      return `const { ${bindings} } = __modules[${JSON.stringify(depId)}];`;
    });
    code = code.replace(SIDE_EFFECT_IMPORT_RE, (match, spec) => {
      const depId = resolveImport(webDir, file, spec);
      deps.push(depId);
      return `__modules[${JSON.stringify(depId)}];`;
    });

    const exports = [];
    for (const m of code.matchAll(EXPORT_DECL_RE)) exports.push({ local: m[1], exported: m[1] });
    code = code.replace(EXPORT_BRACE_RE, (match, body) => {
      for (const item of parseExportNames(body)) exports.push(item);
      return '';
    });
    code = code.replace(EXPORT_PREFIX_RE, '');

    if (/^\s*import\b/m.test(code)) throw new Error(`Unsupported import form in ${id}`);
    if (/^\s*export\b/m.test(code)) throw new Error(`Unsupported export form in ${id}`);

    for (const dep of deps) load(dep);
    visiting.delete(id);
    const returnBody = exports.map((e) => (e.local === e.exported ? e.exported : `${e.exported}: ${e.local}`)).join(', ');
    modules.set(id, { code, returnBody });
  }

  load(entryId);
  return modules;
}

function runtimeScript(runtime) {
  const data = JSON.stringify(runtime);
  return `(function () {
  'use strict';
  var runtime = ${data};
  globalThis.__BLOODBENCH__ = runtime;

  var wasmBytes = null;
  function decodeWasm() {
    if (wasmBytes) return wasmBytes;
    var binary = atob(runtime.wasmBase64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    wasmBytes = bytes;
    return bytes;
  }

  var appBase = new URL('.', location.href);
  var siteBase = new URL((runtime.version && runtime.version.siteRoot) || './', appBase);

  function handledUrl(input) {
    try {
      var raw = typeof input === 'string' ? input : (input && input.url) || String(input);
      var url = new URL(raw, location.href);
      if (location.protocol === 'http:' || location.protocol === 'https:') {
        if (url.origin !== location.origin) return null;
      } else if (url.protocol !== 'file:') {
        return null;
      }
      return url;
    } catch (_) {
      return null;
    }
  }

  function matches(url, base, name) {
    try {
      var target = new URL(name, base);
      return url.pathname === target.pathname && (url.protocol === 'file:' || url.origin === target.origin);
    } catch (_) {
      return false;
    }
  }

  // Older tagged snapshots call fetch() for these three files. Serve the embedded copies so
  // they also run from file:// and without a server. Match only the app's own paths.
  if (typeof globalThis.fetch === 'function' && typeof globalThis.Response === 'function') {
    var nativeFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = function (input, init) {
      var url = handledUrl(input);
      if (url) {
        if (runtime.wasmBase64 && matches(url, appBase, 'bloodbench.wasm')) {
          return Promise.resolve(new Response(decodeWasm(), {
            status: 200,
            headers: { 'Content-Type': 'application/wasm' },
          }));
        }
        if (runtime.version && matches(url, appBase, 'version.json')) {
          return Promise.resolve(new Response(JSON.stringify(runtime.version), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }));
        }
        if (runtime.manifest && matches(url, siteBase, 'versions.json')) {
          return Promise.resolve(new Response(JSON.stringify(runtime.manifest), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }));
        }
      }
      return nativeFetch(input, init);
    };
  }

  // file:// does not resolve directory URLs to index.html, and some browsers restrict
  // history.pushState there. Fix both so old and new snapshots navigate as expected.
  if (location.protocol === 'file:') {
    if (typeof document !== 'undefined') {
      document.addEventListener('click', function (e) {
        var link = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!link || link.target || link.hasAttribute('download')) return;
        var href = link.getAttribute('href');
        if (!href || href.charAt(0) === '#' || /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
        try {
          var url = new URL(href, location.href);
          if (url.protocol !== 'file:') return;
          if (url.pathname.endsWith('/')) {
            url.pathname += 'index.html';
            e.preventDefault();
            location.href = url.href;
          }
        } catch (_) {
          // leave the link alone
        }
      });
    }
    if (typeof history !== 'undefined' && typeof history.pushState === 'function') {
      var nativePush = history.pushState.bind(history);
      history.pushState = function (state, title, url) {
        try {
          return nativePush(state, title, url);
        } catch (_) {
          if (typeof url === 'string') {
            var idx = url.indexOf('#');
            if (idx >= 0) location.hash = url.slice(idx + 1);
          }
          return undefined;
        }
      };
    }
  }
})();`;
}

export function bundleWeb({ webDir, wasmBytes, version, manifest, entry = 'js/app.js' }) {
  const modules = collectModules(webDir, entry);
  const base64 = Buffer.from(wasmBytes).toString('base64');
  const parts = [
    '// BloodBench standalone bundle. Generated by scripts/bundle.mjs; do not edit.',
    runtimeScript({ version, manifest, wasmBase64: base64 }),
    '(function () {',
    "  'use strict';",
    '  const __modules = Object.create(null);',
  ];
  for (const [id, mod] of modules) {
    parts.push(`  __modules[${JSON.stringify(id)}] = (function () {`);
    parts.push(mod.code);
    parts.push(`  return { ${mod.returnBody} };`);
    parts.push('  })();');
  }
  parts.push('})();');
  const code = `${parts.join('\n')}\n`;
  // Parse once with vm.Script so syntax errors fail the build, not the browser.
  new vm.Script(code, { filename: 'bundle.js' });
  return code;
}

export function prepareIndexHtml(html) {
  const scriptRe = /<script\b[^>]*\bsrc=["'](?:\.\/)?(?:js\/app\.js|bundle\.js)["'][^>]*>\s*<\/script>/i;
  if (!scriptRe.test(html)) throw new Error('Could not find the app script tag in index.html');
  return html.replace(scriptRe, '<script src="./bundle.js" defer></script>');
}
