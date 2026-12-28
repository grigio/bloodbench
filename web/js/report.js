// Report card: DOM markup for the on-page card, plus a standalone Canvas2D PNG renderer.
// Both render from the run's stored scoring snapshot (defs/areas/tests) so a run recorded
// under an older benchmark version still renders exactly as it was scored.

import {
  PROTOCOL_VERSION, resolveScoring, formatMetric, formatScore, formatBytes,
  formatDate, formatDeviceLine, safeColor,
} from './protocol.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const DROP_PATH =
  'M12 2C12 2 5 10.2 5 15.2A7 7 0 0 0 19 15.2C19 10.2 12 2 12 2ZM12 18.2A3 3 0 0 1 9 15.2C9 13.3 10.6 11 12 9.1C13.4 11 15 13.3 15 15.2A3 3 0 0 1 12 18.2Z';

export function dropSvg(size = 22, color = 'currentColor') {
  return `<svg class="drop-icon" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="${color}" d="${DROP_PATH}"/></svg>`;
}

export function screenLabel(device) {
  const dpr = Number(device?.dpr || 1);
  return `${device?.screenW ?? '?'} x ${device?.screenH ?? '?'} @ ${dpr.toFixed(dpr % 1 ? 2 : 0)}x`;
}

function runProtocol(run) {
  return run.scoring?.protocol ?? run.protocol ?? run.version?.protocol ?? PROTOCOL_VERSION;
}

export function metaItems(run) {
  const d = run.device || {};
  const v = run.version || {};
  return [
    ['Benchmark version', v.tag || 'current'],
    ['Protocol', `v${runProtocol(run)}`],
    ['Blood compiler', v.bloodVersion || 'unknown'],
    ['Engine wasm', `${formatBytes(v.wasmBytes)}${v.wasmSha256 ? ` / ${String(v.wasmSha256).slice(0, 10)}` : ''}`],
    ['Date', formatDate(run.timestamp)],
    ['Browser', `${d.browser || 'Browser'}${d.browserVersion ? ` ${d.browserVersion}` : ''}`],
    ['Platform', `${d.platform || 'Unknown'}${d.mobile ? ' (mobile)' : ''}`],
    ['Screen resolution', screenLabel(d)],
    ['Viewport', `${d.viewportW ?? '?'} x ${d.viewportH ?? '?'}`],
    ['CPU threads', d.cores ? String(d.cores) : 'n/a'],
    ['Device memory', d.memoryGB ? `${d.memoryGB} GB (reported)` : 'n/a'],
    ['GPU', `${d.gpuRenderer || 'n/a'}${d.gpuVendor ? ` / ${d.gpuVendor}` : ''}`],
    ['WebGL', d.webglVersion || 'n/a'],
    ['Refresh rate', d.displayHz ? `~${d.displayHz} Hz` : 'n/a'],
  ];
}

function axisMax(scores) {
  const top = Math.max(1000, ...scores.filter((s) => Number.isFinite(s)));
  return Math.ceil((top * 1.12) / 500) * 500;
}

function areaColor(defs, key) {
  return safeColor(defs.find((a) => a.key === key)?.color);
}

function buildView(run) {
  const sc = resolveScoring(run);
  const areaDefs = sc.defs.areas || [];
  const testDefs = sc.defs.tests || [];
  const areaScores = areaDefs.map((area) => ({
    area,
    score: Number.isFinite(sc.areas[area.key]) ? sc.areas[area.key] : 0,
  }));
  const maxArea = axisMax(areaScores.map((x) => x.score));
  const tests = testDefs.map((def) => {
    const r = run.results?.[def.key];
    const failed = !r || r.error || !Number.isFinite(r.value) || r.value <= 0;
    return {
      def,
      color: areaColor(areaDefs, def.area),
      failed,
      value: failed ? null : r.value,
      score: Number.isFinite(sc.tests[def.key]) ? sc.tests[def.key] : 0,
    };
  });
  const tier = sc.tier || { name: 'VENOUS', blurb: '' };
  return {
    sc,
    protocol: sc.protocol,
    score: sc.score,
    tier,
    tierClass: String(tier.name || 'venous').toLowerCase(),
    areaScores,
    maxArea,
    tests,
  };
}

/** Build the report card DOM as an HTML string. */
export function reportCardHtml(run) {
  const v = run.version || {};
  const d = run.device || {};
  const view = buildView(run);

  const meta = metaItems(run)
    .map(
      ([label, value]) => `
      <div class="rc-meta-item">
        <div class="rc-meta-label">${escapeHtml(label)}</div>
        <div class="rc-meta-value">${escapeHtml(value)}</div>
      </div>`,
    )
    .join('');

  const areaBars = view.areaScores
    .map(({ area, score }) => {
      const pct = Math.max(1.5, Math.min(100, (score / view.maxArea) * 100));
      const refPct = Math.min(100, (1000 / view.maxArea) * 100);
      const color = safeColor(area.color);
      return `
      <div class="rc-bar-row">
        <div class="rc-bar-head">
          <span class="rc-bar-name">${escapeHtml(area.name)} <em>${Math.round((area.weight || 0) * 100)}% weight</em></span>
          <span class="rc-bar-score" style="color:${color}">${formatScore(score)}</span>
        </div>
        <div class="rc-bar-track">
          <div class="rc-bar-fill" style="width:${pct}%;background:linear-gradient(90deg, ${color}55, ${color})"></div>
          <span class="rc-ref-tick" style="left:${refPct}%" title="Reference = 1000"></span>
        </div>
      </div>`;
    })
    .join('');

  const testRows = view.tests
    .map(({ def, color, failed, value, score }) => {
      if (failed) {
        return `
      <div class="rc-test-row rc-test-missing">
        <span class="rc-test-name"><i style="background:${escapeHtml(color)}"></i>${escapeHtml(def.name)}</span>
        <span class="rc-test-value">failed</span>
        <span class="rc-test-score">n/a</span>
      </div>`;
      }
      return `
      <div class="rc-test-row">
        <span class="rc-test-name"><i style="background:${escapeHtml(color)}"></i>${escapeHtml(def.name)}</span>
        <span class="rc-test-value">${escapeHtml(formatMetric(def, value))}</span>
        <span class="rc-test-score">${formatScore(score)}</span>
      </div>`;
    })
    .join('');

  return `
  <article class="report-card" data-tier="${escapeHtml(view.tierClass)}">
    <header class="rc-head">
      <div class="rc-brand">
        ${dropSvg(32, '#ff2442')}
        <div>
          <div class="rc-title">BLOODBENCH</div>
          <div class="rc-sub">REPORT CARD</div>
        </div>
      </div>
      <div class="rc-badges">
        <span class="badge badge-version">${escapeHtml(v.tag || 'current')}</span>
        <span class="badge">protocol v${escapeHtml(view.protocol)}</span>
        <span class="badge badge-blood">blood ${escapeHtml(v.bloodVersion || '?')}</span>
        ${view.sc.complete ? '' : '<span class="badge badge-warn">incomplete</span>'}
      </div>
    </header>

    <section class="rc-hero">
      <div class="rc-score-block">
        <div class="rc-score-label">BLOODBENCH INDEX</div>
        <div class="rc-score">${formatScore(view.score)}</div>
        <div class="rc-score-note">1000 = protocol reference machine</div>
      </div>
      <div class="rc-tier">
        <div class="rc-tier-label">TIER</div>
        <div class="rc-tier-name rc-tier-${escapeHtml(view.tierClass)}">${escapeHtml(view.tier.name)}</div>
        <div class="rc-tier-blurb">${escapeHtml(view.tier.blurb || '')}</div>
      </div>
    </section>

    <section class="rc-section">
      <h3 class="rc-h">Area scores</h3>
      <div class="rc-bars">${areaBars}</div>
    </section>

    <section class="rc-section">
      <h3 class="rc-h">Machine &amp; build</h3>
      <div class="rc-meta">${meta}</div>
    </section>

    <section class="rc-section">
      <h3 class="rc-h">Test detail</h3>
      <div class="rc-tests">${testRows}</div>
    </section>

    <footer class="rc-foot">
      <span>${escapeHtml(formatDeviceLine(d))} / ${formatScore(view.score)} pts / ${escapeHtml(view.tier.name)}</span>
      <span>${view.sc.complete ? 'all tests completed' : 'incomplete run'} / wasm kernels verified / 0 host imports</span>
    </footer>
  </article>`;
}

// Canvas2D PNG renderer

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
  let s = String(text ?? '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  while (s.length > 1 && ctx.measureText(`${s}...`).width > maxWidth) s = s.slice(0, -1);
  return `${s}...`;
}

function drawDrop(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.fillStyle = color;
  ctx.fill(new Path2D(DROP_PATH));
  ctx.restore();
}

function tierColor(name) {
  const map = {
    SANGUINE: '#ff3d58',
    AORTIC: '#ff7a3d',
    ARTERIAL: '#ffc53d',
    CAPILLARY: '#ff9fb8',
    VENOUS: '#c7b2d6',
    INCOMPLETE: '#d9a04a',
  };
  return map[String(name || '').toUpperCase()] || '#ff3d58';
}

/** Render the full report card to a standalone PNG canvas. */
export function renderReportCardCanvas(run) {
  const view = buildView(run);
  const d = run.device || {};
  const v = run.version || {};
  const meta = metaItems(run);
  const metaRows = Math.ceil(meta.length / 2);
  const testRows = view.tests.length;

  const W = 1200;
  const M = 58;
  const yHead = 52;
  const yHero = 152;
  const hHero = 178;
  const yAreas = yHero + hHero + 34;
  const hAreas = 46 + view.areaScores.length * 62;
  const yMeta = yAreas + hAreas + 28;
  const hMeta = 46 + metaRows * 52;
  const yTests = yMeta + hMeta + 24;
  const hTests = 46 + testRows * 34;
  const H = yTests + hTests + 78;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // Background.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#100407');
  bg.addColorStop(0.5, '#16060b');
  bg.addColorStop(1, '#0a0305');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.82, 120, 10, W * 0.82, 120, 620);
  glow.addColorStop(0, 'rgba(255, 36, 66, 0.20)');
  glow.addColorStop(1, 'rgba(255, 36, 66, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const glow2 = ctx.createRadialGradient(120, H - 80, 10, 120, H - 80, 520);
  glow2.addColorStop(0, 'rgba(140, 10, 40, 0.22)');
  glow2.addColorStop(1, 'rgba(140, 10, 40, 0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, W, H);

  // Outer border.
  ctx.strokeStyle = 'rgba(255, 70, 96, 0.35)';
  ctx.lineWidth = 2;
  roundRect(ctx, 18, 18, W - 36, H - 36, 26);
  ctx.stroke();

  const sans = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

  // Header.
  drawDrop(ctx, M + 18, yHead + 20, 38, '#ff2442');
  ctx.fillStyle = '#fff3f4';
  ctx.font = `900 32px ${sans}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText('BLOODBENCH', M + 48, yHead + 12);
  ctx.fillStyle = '#ff5c72';
  ctx.font = `700 14px ${mono}`;
  ctx.fillText('R E P O R T   C A R D', M + 50, yHead + 38);

  // Badges on the right.
  const badges = [v.tag || 'current', `protocol v${view.protocol}`, `blood ${v.bloodVersion || '?'}`];
  if (!view.sc.complete) badges.push('incomplete');
  ctx.font = `700 15px ${mono}`;
  let bx = W - M;
  for (let i = badges.length - 1; i >= 0; i--) {
    const tw = ctx.measureText(badges[i]).width + 26;
    bx -= tw;
    ctx.fillStyle = i === 0 ? 'rgba(255, 36, 66, 0.24)' : 'rgba(255, 255, 255, 0.06)';
    roundRect(ctx, bx, yHead + 4, tw, 34, 17);
    ctx.fill();
    ctx.strokeStyle = i === 0 ? 'rgba(255, 70, 96, 0.7)' : 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = i === 0 ? '#ffd5da' : '#d9c9cc';
    ctx.textAlign = 'center';
    ctx.fillText(badges[i], bx + tw / 2, yHead + 22);
    ctx.textAlign = 'left';
    bx -= 10;
  }

  // Hero score + tier.
  roundRect(ctx, M, yHero, W - 2 * M, hHero, 22);
  const heroBg = ctx.createLinearGradient(M, yHero, W - M, yHero + hHero);
  heroBg.addColorStop(0, 'rgba(255, 36, 66, 0.16)');
  heroBg.addColorStop(1, 'rgba(255, 138, 61, 0.05)');
  ctx.fillStyle = heroBg;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 80, 105, 0.35)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#c9a4ab';
  ctx.font = `700 14px ${mono}`;
  ctx.fillText('B L O O D B E N C H   I N D E X', M + 34, yHero + 38);
  ctx.fillStyle = '#fff5f6';
  ctx.font = `900 86px ${sans}`;
  ctx.fillText(formatScore(view.score), M + 32, yHero + 104);
  ctx.fillStyle = '#9f8388';
  ctx.font = `500 14px ${sans}`;
  ctx.fillText('1000 = protocol reference machine', M + 36, yHero + 150);

  // Tier on the right.
  const tier = view.tier;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#c9a4ab';
  ctx.font = `700 13px ${mono}`;
  ctx.fillText('T I E R', W - M - 36, yHero + 38);
  ctx.fillStyle = tierColor(tier.name);
  ctx.font = `900 46px ${sans}`;
  ctx.fillText(tier.name, W - M - 34, yHero + 86);
  ctx.fillStyle = '#c4a8ad';
  ctx.font = `500 15px ${sans}`;
  ctx.fillText(fitText(ctx, tier.blurb || '', 430), W - M - 34, yHero + 130);
  ctx.textAlign = 'left';

  // Area bars.
  ctx.fillStyle = '#fff3f4';
  ctx.font = `800 19px ${sans}`;
  ctx.fillText('Area scores', M + 4, yAreas + 14);
  ctx.fillStyle = '#8e7378';
  ctx.font = `500 13px ${sans}`;
  ctx.fillText('weighted geometric mean per area / tick = 1000 reference', M + 138, yAreas + 15);

  let y = yAreas + 46;
  for (const { area, score } of view.areaScores) {
    const color = safeColor(area.color);
    const pct = Math.max(0.015, Math.min(1, score / view.maxArea));
    ctx.fillStyle = '#f2dfe2';
    ctx.font = `700 18px ${sans}`;
    ctx.fillText(area.name, M + 4, y + 6);
    const nameW = ctx.measureText(area.name).width;
    ctx.fillStyle = '#9a7d82';
    ctx.font = `600 13px ${mono}`;
    ctx.fillText(`${Math.round((area.weight || 0) * 100)}%`, M + 14 + nameW, y + 7);

    ctx.textAlign = 'right';
    ctx.fillStyle = color;
    ctx.font = `800 22px ${mono}`;
    ctx.fillText(formatScore(score), W - M - 4, y + 4);
    ctx.textAlign = 'left';

    const trackX = M + 4;
    const trackY = y + 22;
    const trackW = W - 2 * M - 8;
    roundRect(ctx, trackX, trackY, trackW, 18, 9);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fill();
    const fillW = Math.max(8, trackW * pct);
    const grad = ctx.createLinearGradient(trackX, 0, trackX + fillW, 0);
    grad.addColorStop(0, `${color}55`);
    grad.addColorStop(1, color);
    roundRect(ctx, trackX, trackY, fillW, 18, 9);
    ctx.fillStyle = grad;
    ctx.fill();
    const tickX = trackX + trackW * Math.min(1, 1000 / view.maxArea);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.fillRect(tickX, trackY - 4, 2, 26);
    y += 62;
  }

  // Metadata card.
  roundRect(ctx, M, yMeta, W - 2 * M, hMeta, 20);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#fff3f4';
  ctx.font = `800 19px ${sans}`;
  ctx.fillText('Machine & build', M + 26, yMeta + 30);
  const colW = (W - 2 * M - 52) / 2;
  meta.forEach(([label, value], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const mx = M + 26 + col * (colW + 8);
    const my = yMeta + 58 + row * 52;
    ctx.fillStyle = '#937a7f';
    ctx.font = `700 11px ${mono}`;
    ctx.fillText(label.toUpperCase(), mx, my);
    ctx.fillStyle = '#f1e2e4';
    ctx.font = `600 16px ${sans}`;
    ctx.fillText(fitText(ctx, value, colW - 18), mx, my + 21);
  });

  // Test detail card.
  roundRect(ctx, M, yTests, W - 2 * M, hTests, 20);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#fff3f4';
  ctx.font = `800 19px ${sans}`;
  ctx.fillText('Test detail', M + 26, yTests + 30);
  let ty = yTests + 60;
  for (const { def, color, failed, value, score } of view.tests) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(M + 34, ty, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ecd9dc';
    ctx.font = `600 16px ${sans}`;
    ctx.fillText(def.name, M + 50, ty);
    ctx.fillStyle = '#a88c91';
    ctx.font = `600 14px ${mono}`;
    ctx.fillText(failed ? 'failed' : formatMetric(def, value), M + 330, ty);
    ctx.textAlign = 'right';
    ctx.fillStyle = failed ? '#7c666a' : '#ffd4da';
    ctx.font = `700 16px ${mono}`;
    ctx.fillText(failed ? 'n/a' : formatScore(score), W - M - 28, ty);
    ctx.textAlign = 'left';
    ty += 34;
  }

  // Footer.
  const fy = H - 38;
  ctx.fillStyle = '#8d7378';
  ctx.font = `600 13px ${mono}`;
  ctx.fillText(`${formatDate(run.timestamp)}  /  ${formatDeviceLine(d)}  /  wasm verified, 0 host imports`, M + 4, fy);
  ctx.textAlign = 'right';
  ctx.fillText('BLOODBENCH', W - M - 4, fy);
  ctx.textAlign = 'left';

  return canvas;
}

export function downloadReportCardPNG(run) {
  const canvas = renderReportCardCanvas(run);
  const rawTag = String(run.version?.tag || 'current');
  const tag = rawTag.replace(/[^A-Za-z0-9._+-]+/g, '_').replace(/^\.+/, '').slice(0, 64) || 'current';
  const filename = `bloodbench-${tag}-${Math.round(resolveScoring(run).score)}-${String(run.timestamp || '').slice(0, 10)}.png`;
  const save = (url) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      try {
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error('Could not encode report card PNG'));
            return;
          }
          const url = URL.createObjectURL(blob);
          save(url);
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          resolve(true);
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    } else {
      save(canvas.toDataURL('image/png'));
      resolve(true);
    }
  });
}
