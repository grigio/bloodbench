// BloodBench WebGL renderer and GPU benchmark.
// One canvas doubles as the live "reactor" visual and the WebGL shader benchmark.
// The shader is deliberately heavy (32 fractal iterations per pixel, 4 biconcave cells)
// and resolution independent throughput (MPix/s) is measured with synchronous readback.

const VERT = `
attribute vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const FRAG = `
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
    this.program = null;
    this.buf = null;
    this.loc = {};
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
      this.program = null;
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
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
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
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(program);
    this.gl = gl;
    this.program = program;
    this.buf = buf;
    this.loc = {
      res: gl.getUniformLocation(program, 'u_res'),
      time: gl.getUniformLocation(program, 'u_time'),
    };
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

  draw(timeSeconds) {
    if (!this.gl) this.init();
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.uniform2f(this.loc.res, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.loc.time, timeSeconds);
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

  async benchmark({ onProgress, onStart, signal, mobile } = {}) {
    this.init();
    if (this.lost) throw new Error('WebGL context lost');
    const gl = this.gl;
    this.measuring = true;
    const pixel = this.pixel;
    const readPx = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    };
    const timeDraws = (count, t0) => {
      const start = performance.now();
      for (let i = 0; i < count; i++) this.draw(t0 + i * 0.016);
      readPx();
      const elapsed = performance.now() - start;
      if (gl.isContextLost()) throw new Error('WebGL context lost during benchmark');
      return elapsed;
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

      const targetMs = mobile ? 1400 : 1800;
      const totalPixels = size * size;
      const drawsPerBatch = msPerDraw < 6 ? 4 : 2;
      const rates = [];
      const allRates = [];
      let measuredMs = 0;
      let measuredPixels = 0;
      let windowPixels = 0;
      let windowMs = 0;
      let batchIndex = 0;
      const t0 = performance.now();
      if (onStart) onStart('webgl', { key: 'webgl' });
      while (measuredMs < targetMs) {
        checkAbort();
        const dt = timeDraws(drawsPerBatch, (performance.now() - t0) / 1000);
        const px = totalPixels * drawsPerBatch;
        measuredMs += dt;
        measuredPixels += px;
        windowMs += dt;
        windowPixels += px;
        batchIndex += 1;
        if (windowMs >= (mobile ? 140 : 220) || measuredMs >= targetMs) {
          const rate = windowPixels / (windowMs / 1000); // pixels/s
          rates.push(rate);
          allRates.push(rate);
          if (onProgress) onProgress('webgl', rate, rates.length - 1);
          windowMs = 0;
          windowPixels = 0;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (batchIndex > 100000) break;
      }
      const sorted = [...rates].sort((a, b) => a - b);
      const median = sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      return {
        key: 'webgl',
        value: median,
        samples: rates,
        checksum: null,
        meta: {
          internalSize: size,
          internalWidth: size,
          internalHeight: size,
          batches: batchIndex,
          measuredMs: Math.round(measuredMs),
          drawsPerBatch,
          webglVersion: this.versionName,
        },
      };
    } finally {
      this.measuring = false;
    }
  }
}
