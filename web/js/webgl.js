// BloodBench WebGL renderer and GPU benchmark.
// One canvas doubles as the live "reactor" visual and the WebGL shader benchmark.
// The shader is deliberately heavy (32 fractal iterations per pixel, 4 biconcave cells)
// and resolution independent throughput (MPix/s) is measured with synchronous readback.

const VERT = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const PLASMA_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
uniform float u_time;

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - u_res) / min(u_res.x, u_res.y);
  float t = u_time;
  float r = length(uv);
  float ang = atan(uv.y, uv.x);

  // Six-fold kaleidoscope.
  float sector = 1.04719755;
  ang = mod(ang + t * 0.07, sector) - sector * 0.5;
  ang = abs(ang);
  vec2 p = vec2(cos(ang), sin(ang)) * r;

  // Warped Julia orbit with orbit trap and glow.
  p = rot(t * 0.10 + 0.25 * sin(t * 0.23)) * p * 1.45;
  vec2 warp = p + 0.12 * vec2(sin(p.y * 3.1 + t * 0.4), cos(p.x * 2.7 - t * 0.3));
  vec2 c = vec2(-0.745 + 0.10 * sin(t * 0.21), 0.186 + 0.10 * cos(t * 0.17));
  vec2 z = warp;

  float trap = 8.0;
  float glow = 0.0;
  for (int i = 0; i < 32; i++) {
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    float m = dot(z, z);
    trap = min(trap, abs(length(z) - 0.65));
    glow += 1.0 / (1.0 + m * 6.0);
    if (m > 24.0) break;
  }

  // Palette: deep maroon to arterial crimson with hot plasma highlights.
  vec3 col = vec3(0.015, 0.002, 0.004);
  col += vec3(0.10, 0.005, 0.015) * glow;
  col += vec3(1.00, 0.08, 0.14) * pow(glow * 0.055, 2.0);
  col += vec3(1.00, 0.72, 0.55) * pow(max(0.0, 0.14 - trap), 1.4) * 2.2;
  col += vec3(0.50, 0.01, 0.06) * smoothstep(0.35, 0.0, trap) * 0.6;

  // Biconcave blood cells drifting through the plasma.
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 cp = vec2(cos(t * 0.17 + fi * 1.9), sin(t * 0.13 + fi * 2.7)) * (0.42 + 0.08 * fi);
    vec2 q = rot(t * 0.2 + fi * 1.3) * (uv - cp);
    q.y *= 1.35;
    float rr = length(q) + 0.10 * q.x * q.x;
    vec2 qn = q / max(rr, 1e-4);
    float body = smoothstep(0.17, 0.12, rr);
    float rim = smoothstep(0.165, 0.145, rr) * smoothstep(0.085, 0.13, rr + 0.022 * q.x);
    float dimple = exp(-rr * rr * 160.0);
    float sheen = pow(max(0.0, dot(qn, normalize(vec2(-0.6, 0.8)))), 6.0);
    vec3 cellCol = vec3(0.55, 0.015, 0.05) * body;
    cellCol += vec3(1.0, 0.22, 0.18) * sheen * 0.55;
    cellCol -= vec3(0.20, 0.0, 0.01) * dimple * 0.6;
    cellCol += vec3(1.0, 0.35, 0.25) * rim * 0.28;
    col = mix(col, col * 0.25 + cellCol, smoothstep(0.0, 0.02, rim + body * 0.65) * 0.72);
  }

  // Vignette, faint scanline and grain.
  col *= 1.0 - 0.62 * smoothstep(0.25, 1.35, r);
  col *= 0.94 + 0.06 * sin(gl_FragCoord.y * 1.5);
  col += (hash21(gl_FragCoord.xy + fract(t) * 73.0) - 0.5) * 0.028;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

// Voronoi Drops: raymarched 3D red droplets exploding over an animated Voronoi field.
const DROPS_FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 u_res;
uniform float u_time;

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  float n = hash21(p + vec2(13.1, 7.7));
  return vec2(n, fract(n * 57.31 + 0.37));
}

// Animated Voronoi: returns (F1, F2, cell seed).
vec3 voronoi(vec2 x, float tm) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float f1 = 9.0;
  float f2 = 9.0;
  float cell = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      o = 0.5 + 0.42 * sin(tm * 0.85 + 6.2831 * o);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        cell = hash21(n + g + vec2(3.7, 1.3));
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return vec3(sqrt(f1), sqrt(f2), cell);
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// Returns (signed distance, drop id). Drops stretch into teardrop tails while exploding.
vec2 mapDrops(vec3 p, float tm) {
  float best = 10.0;
  float bestId = 0.0;
  float burst = 0.5 + 0.5 * sin(tm * 1.35);
  float travel = 0.42 + 0.78 * burst;
  for (int i = 0; i < 10; i++) {
    float fi = float(i);
    float a = fi * 2.399963 + tm * (0.32 + 0.045 * fi);
    float z = 0.62 * sin(fi * 1.7 + tm * 0.6);
    vec3 dir = normalize(vec3(
      cos(a) * (0.72 + 0.28 * sin(fi * 2.1)),
      sin(a) * (0.72 + 0.28 * cos(fi * 1.3)),
      z + 0.001
    ));
    float seed = hash21(vec2(fi + 1.3, 4.7));
    vec3 c = dir * travel * (0.78 + 0.34 * seed);
    float rad = (0.075 + 0.07 * seed) * (0.62 + 0.48 * burst);
    float tailLen = (0.30 + 0.22 * seed) * burst;
    vec3 tail = c - dir * tailLen;
    float head = length(p - c) - rad;
    vec3 pa = p - tail;
    vec3 ba = c - tail;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
    float body = length(pa - ba * h) - rad * (0.42 + 0.58 * h);
    float d = smin(head, body, rad * 0.8);
    if (d < best) {
      best = d;
      bestId = seed;
    }
  }
  return vec2(best, bestId);
}

vec3 envColor(vec3 r) {
  float sky = clamp(r.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 c = mix(vec3(0.015, 0.002, 0.004), vec3(0.28, 0.04, 0.06), sky);
  float hot = pow(max(dot(r, normalize(vec3(-0.45, 0.78, 0.52))), 0.0), 18.0);
  return c + vec3(1.0, 0.62, 0.55) * hot * 1.4;
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - u_res) / min(u_res.x, u_res.y);
  float tm = u_time;
  float burst = 0.5 + 0.5 * sin(tm * 1.35);

  // Slow orbiting camera gives the exploding drops real depth.
  float orbit = 0.24 * sin(tm * 0.31);
  vec2 camUv = rot(orbit) * uv;
  vec3 ro = vec3(0.0, 0.0, 3.5);
  vec3 rd = normalize(vec3(camUv, -2.55));
  rd.xy = rot(0.08 * sin(tm * 0.23)) * rd.xy;

  float dist = 0.0;
  float hit = 0.0;
  float dropId = 0.0;
  for (int i = 0; i < 32; i++) {
    vec3 p = ro + rd * dist;
    vec2 res = mapDrops(p, tm);
    if (res.x < 0.0015) {
      hit = 1.0;
      dropId = res.y;
      break;
    }
    dist += max(res.x * 0.72, 0.0015);
    if (dist > 6.0) break;
  }

  vec3 col = vec3(0.012, 0.002, 0.004);
  if (hit < 0.5) {
    // Voronoi backdrop plane, shaded like raised plasma cells with glowing seams.
    float bgT = (-1.15 - ro.z) / rd.z;
    vec2 bp = (ro + rd * bgT).xy;
    float zoom = 1.05 + 0.42 * burst;
    vec3 v1 = voronoi(bp * 2.25 * zoom + vec2(3.1, 1.7), tm);
    vec3 v2 = voronoi(rot(0.5) * bp * 4.4 * zoom + vec2(-2.0, 5.2), tm * 0.7);
    float f1 = v1.x;
    float f2 = v1.y;
    float edge = smoothstep(0.0, 0.085, f2 - f1);
    float inner = smoothstep(0.55, 0.0, f1);
    float cells = (1.0 - edge) * 0.95;
    vec3 cellBase = mix(vec3(0.05, 0.006, 0.01), vec3(0.36, 0.025, 0.055), v1.z * 0.65 + inner * 0.35);
    float bevel = 0.55 + 0.45 * inner;
    col = cellBase * bevel * (0.65 + 0.35 * edge);
    col += vec3(1.0, 0.10, 0.16) * cells * (0.55 + 0.55 * burst);
    col += vec3(0.55, 0.03, 0.09) * (1.0 - smoothstep(0.0, 0.05, v2.y - v2.x)) * 0.35;
    float r = length(bp);
    float waveR = 0.35 + 1.85 * burst;
    float wave = smoothstep(0.32, 0.0, abs(r - waveR));
    col += vec3(1.0, 0.22, 0.26) * wave * 0.42;
    col += vec3(0.55, 0.02, 0.06) * exp(-r * r * 1.1) * (0.35 + 0.45 * burst);
    col *= 1.0 - 0.45 * smoothstep(0.6, 1.75, length(uv));
  } else {
    vec3 p = ro + rd * dist;
    vec3 e = vec3(0.0025, 0.0, 0.0);
    vec3 n = normalize(vec3(
      mapDrops(p + e.xyy, tm).x - mapDrops(p - e.xyy, tm).x,
      mapDrops(p + e.yxy, tm).x - mapDrops(p - e.yxy, tm).x,
      mapDrops(p + e.yyx, tm).x - mapDrops(p - e.yyx, tm).x
    ));
    vec3 V = -rd;
    vec3 L = normalize(vec3(-0.45, 0.78, 0.72));
    float ndl = max(dot(n, L), 0.0);
    float wrap = clamp((dot(n, L) + 0.45) / 1.45, 0.0, 1.0);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(n, H), 0.0), 72.0);
    float fres = pow(1.0 - max(dot(n, V), 0.0), 3.2);
    vec3 R = reflect(rd, n);
    vec3 deep = mix(vec3(0.26, 0.006, 0.012), vec3(0.82, 0.025, 0.045), 0.45 + 0.55 * dropId);
    vec3 bodyCol = deep * (0.28 + 0.95 * wrap);
    // Subsurface glow through the thinner edges of the liquid.
    bodyCol += vec3(0.95, 0.07, 0.10) * pow(wrap, 4.0) * 0.45;
    bodyCol += vec3(0.85, 0.03, 0.06) * fres * 0.65;
    // Caustic streaks from the Voronoi field refracted through the drop.
    vec2 causticUv = p.xy * vec2(1.6, 1.9) + n.xy * 0.35;
    vec3 vd = voronoi(causticUv + vec2(tm * 0.2, 0.0), tm);
    float caustic = (1.0 - smoothstep(0.0, 0.09, vd.y - vd.x)) * (0.3 + 0.7 * wrap);
    bodyCol += vec3(1.0, 0.18, 0.16) * caustic * 0.35;
    col = bodyCol * (0.35 + 0.65 * ndl);
    col += envColor(R) * (0.28 + 0.72 * fres);
    col += vec3(1.0, 0.86, 0.8) * spec * 1.65;
    col += vec3(0.45, 0.02, 0.05) * pow(1.0 - max(dot(n, V), 0.0), 5.0) * 0.3;
  }

  col += (hash21(gl_FragCoord.xy + fract(tm) * 91.0) - 0.5) * 0.018;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'unknown shader error';
    gl.deleteShader(sh);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return sh;
}

export class GLRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = null;
    this.versionName = '';
    this.programs = null;
    this.activeKey = 'plasma';
    this.buf = null;
    this.lost = false;
    this.measuring = false;
    this.hold = false;
    this.raf = 0;
    this.startTime = performance.now();
    this.reducedMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.pixel = new Uint8Array(4);
    this.visible = true;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      this.gl = null;
      this.programs = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      try {
        this.init();
      } catch {
        // surfaced on next ensure()
      }
    });
    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => {
        this.visible = entries.some((e) => e.isIntersecting);
      });
      io.observe(canvas);
      this.io = io;
    }
  }

  buildProgram(gl, fragSrc) {
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragSrc);
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'a_pos');
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || 'link failed';
      gl.deleteProgram(program);
      throw new Error(`Shader link failed: ${log}`);
    }
    return {
      program,
      res: gl.getUniformLocation(program, 'u_res'),
      time: gl.getUniformLocation(program, 'u_time'),
    };
  }

  init() {
    if (this.gl) return;
    const opts = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    let gl = this.canvas.getContext('webgl2', opts);
    if (gl) this.versionName = 'WebGL2';
    else {
      gl = this.canvas.getContext('webgl', opts) || this.canvas.getContext('experimental-webgl', opts);
      if (gl) this.versionName = 'WebGL1';
    }
    if (!gl) throw new Error('WebGL is not available in this browser');
    if (this.canvas.width < 2 || this.canvas.height < 2) {
      this.canvas.width = 256;
      this.canvas.height = 256;
    }
    const programs = {
      plasma: this.buildProgram(gl, PLASMA_FRAG),
      voronoi: this.buildProgram(gl, DROPS_FRAG),
    };
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(programs[this.activeKey].program);
    this.gl = gl;
    this.programs = programs;
    this.buf = buf;
  }

  info() {
    try {
      this.init();
    } catch (err) {
      return { supported: false, error: String(err.message || err) };
    }
    const gl = this.gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const highp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    return {
      supported: true,
      version: this.versionName,
      vendor: String(vendor || ''),
      renderer: String(renderer || ''),
      highp: !!highp && highp.precision > 0,
    };
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  draw(timeSeconds, key = this.activeKey) {
    if (!this.gl) this.init();
    const gl = this.gl;
    const prog = this.programs[key] || this.programs.plasma;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(prog.program);
    gl.uniform2f(prog.res, this.canvas.width, this.canvas.height);
    gl.uniform1f(prog.time, timeSeconds);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Low-resolution idle animation. Paused while measuring or off screen. */
  startIdle() {
    try {
      this.init();
    } catch {
      return;
    }
    if (this.reducedMotion) {
      this.resize(256, 256);
      this.draw(12.0);
      return;
    }
    const loop = (now) => {
      this.raf = requestAnimationFrame(loop);
      if (this.measuring || this.hold || this.lost || !this.visible || document.hidden) return;
      const rect = this.canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const side = Math.max(160, Math.min(320, Math.round((rect.width || 300) * dpr)));
      if (this.canvas.width !== side || this.canvas.height !== side) this.resize(side, side);
      this.draw((now - this.startTime) / 1000);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stopIdle() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Hold pauses the idle animation (used while CPU benchmarks are running). */
  setHold(value) {
    this.hold = !!value;
  }

  /** Freeze a nice frame for the report card / poster. */
  renderPoster(w = 384, h = 384, time = 7.25) {
    try {
      this.init();
    } catch {
      return false;
    }
    this.resize(w, h);
    this.draw(time);
    return true;
  }

  async benchmark(shaderKey = 'plasma', opts = {}) {
    if (shaderKey && typeof shaderKey === 'object') {
      opts = shaderKey;
      shaderKey = 'plasma';
    }
    const { onProgress, onStart, signal, mobile } = opts || {};
    this.init();
    if (this.lost) throw new Error('WebGL context lost');
    const gl = this.gl;
    if (!this.programs[shaderKey]) throw new Error(`Unknown shader benchmark: ${shaderKey}`);
    this.measuring = true;
    const previousKey = this.activeKey;
    this.activeKey = shaderKey;
    const pixel = this.pixel;
    const readPx = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    };
    const timeDraws = (count, t0) => {
      const start = performance.now();
      for (let i = 0; i < count; i++) this.draw(t0 + i * 0.016, shaderKey);
      readPx();
      const elapsed = performance.now() - start;
      if (gl.isContextLost()) throw new Error('WebGL context lost during benchmark');
      return elapsed;
    };
    const verifyFrame = (tm) => {
      this.draw(tm, shaderKey);
      const sz = 4;
      const buf = new Uint8Array(sz * sz * 4);
      const w = this.canvas.width;
      const h = this.canvas.height;
      const points = [
        [0, 0],
        [w - sz, 0],
        [0, h - sz],
        [w - sz, h - sz],
        [(w - sz) >> 1, (h - sz) >> 1],
      ];
      let max = 0;
      let min = 255;
      let hash = 2166136261;
      for (const [x, y] of points) {
        gl.readPixels(x, y, sz, sz, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        for (let i = 0; i < buf.length; i++) {
          const v = buf[i];
          if (v > max) max = v;
          if (v < min) min = v;
          hash ^= v;
          hash = Math.imul(hash, 16777619) >>> 0;
        }
      }
      if (max < 8 || max - min < 2) {
        throw new Error(`${shaderKey}: shader rendered a blank frame`);
      }
      return `0x${hash.toString(16).padStart(8, '0')}`;
    };
    const checkAbort = () => {
      if (signal && signal.aborted) {
        const err = new Error('Benchmark cancelled');
        err.name = 'AbortError';
        throw err;
      }
    };

    try {
      // Adaptive internal resolution: keep draws in a measurable range on slow phones.
      const sizes = [512, 384, 256, 160];
      let size = 512;
      let msPerDraw = 0;
      const tooSlow = mobile ? 90 : 180;
      for (let attempt = 0; attempt < sizes.length; attempt++) {
        size = sizes[attempt];
        this.resize(size, size);
        // Warm up shader / driver on this size.
        timeDraws(1, 1.0);
        const probe = timeDraws(1, 1.1);
        if (probe > tooSlow && attempt < sizes.length - 1) continue;
        timeDraws(1, 1.2);
        const elapsed = timeDraws(2, 1.3);
        msPerDraw = elapsed / 2;
        if (msPerDraw <= (mobile ? 28 : 45)) break;
      }

      const checksum = verifyFrame(1.45);
      const targetMs = mobile ? 1400 : 1800;
      const totalPixels = size * size;
      const drawsPerBatch = msPerDraw < 6 ? 4 : 2;
      const rates = [];
      let measuredMs = 0;
      let windowPixels = 0;
      let windowMs = 0;
      let batchIndex = 0;
      const t0 = performance.now();
      if (onStart) onStart(shaderKey, { key: shaderKey });
      while (measuredMs < targetMs) {
        checkAbort();
        const dt = timeDraws(drawsPerBatch, (performance.now() - t0) / 1000);
        const px = totalPixels * drawsPerBatch;
        measuredMs += dt;
        windowMs += dt;
        windowPixels += px;
        batchIndex += 1;
        if (windowMs >= (mobile ? 140 : 220) || measuredMs >= targetMs) {
          const rate = windowPixels / (windowMs / 1000); // pixels/s
          rates.push(rate);
          if (onProgress) onProgress(shaderKey, rate, rates.length - 1);
          windowMs = 0;
          windowPixels = 0;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (batchIndex > 100000) break;
      }
      const sorted = [...rates].sort((a, b) => a - b);
      const median = sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      return {
        key: shaderKey,
        value: median,
        samples: rates,
        checksum,
        meta: {
          internalSize: size,
          internalWidth: size,
          internalHeight: size,
          batches: batchIndex,
          measuredMs: Math.round(measuredMs),
          drawsPerBatch,
          webglVersion: this.versionName,
          shader: shaderKey,
        },
      };
    } finally {
      this.activeKey = previousKey;
      this.measuring = false;
    }
  }
}
