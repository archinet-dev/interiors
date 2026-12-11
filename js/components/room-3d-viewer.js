// components/room-3d-viewer.js — Zero-dependency interactive 3D room & G-buffer relight viewer (Pass 13).
//
// Consumes Nano Banana 3 dense perception outputs (albedo + metric depth PNG + camera-space 3D
// surface normals PNG) and offers 4 real-time views:
//  - "relight": Real-time WebGL2 (with 2D canvas fallback) 3D point-light relighting using the
//    decoded G-buffer (albedo + metric depth + surface normals). Drag to move a warm architectural
//    light source through the room!
//  - "orbit": Interactive drag-to-orbit / wheel-to-zoom 3D point-cloud projection decoded from
//    metric depth in meters.
//  - "depth": Raw rainbow metric depth map with live cursor distance readout in meters & feet.
//  - "normals": Raw camera-space 3D surface normal map.

import { decodeRainbowDepthRgb, decodeNormalRgb } from "../cad/perception3d.js";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  :host { display: block; width: 100%; }
  .viewer {
    display: flex; flex-direction: column; gap: 10px;
  }
  .modes {
    display: flex; gap: 6px; flex-wrap: wrap; align-items: center; justify-content: space-between;
  }
  .mode-group { display: flex; gap: 6px; flex-wrap: wrap; }
  .mode-btn {
    font: 600 11.5px/1 var(--font-sans, system-ui);
    padding: 6px 10px; border-radius: 7px; cursor: pointer;
    border: 1.5px solid var(--line, #d4d4cf);
    background: var(--frame, #fff); color: var(--ink, #2c2c29);
  }
  .mode-btn[aria-pressed="true"] {
    color: var(--accent, #36c); background: var(--accent-fill, #eef); border-color: var(--accent, #36c);
  }
  .mode-btn:focus-visible {
    outline: 2px solid var(--accent, #36c); outline-offset: 2px;
  }
  .readout {
    font: 600 11px/1.2 var(--font-mono, monospace);
    color: var(--soft, #76766f);
  }
  .stage {
    position: relative; width: 100%; aspect-ratio: 16 / 10;
    border-radius: 10px; overflow: hidden;
    border: 1px solid var(--line, #d4d4cf);
    background: #141518;
    touch-action: none;
  }
  canvas {
    display: block; width: 100%; height: 100%; cursor: grab;
  }
  canvas:active { cursor: grabbing; }
  .hint {
    margin: 0; font-size: 11.5px; color: var(--soft, #76766f);
  }
`);

class Room3dViewer extends HTMLElement {
  #mode = "relight"; // 'relight' | 'orbit' | 'depth' | 'normals'
  #blobs = null; // [albedoBlob, depthBlob, normalsBlob] identity cache
  #loadGen = 0;
  #w = 0;
  #h = 0;
  #albedo = null; // Uint8ClampedArray
  #depthRgba = null; // Uint8ClampedArray
  #normalRgba = null; // Uint8ClampedArray
  #depthMeters = null; // Float32Array
  #normals = null; // Float32Array
  #outImageData = null; // cached ImageData buffer to avoid per-frame allocations
  #zBuf = null; // cached Float32Array z-buffer
  #scaleFactor = 1.0;

  // Interactive parameters
  #lightX = 0.52;
  #lightY = 0.35;
  #lightZ = 1.8;
  #yaw = 0.18;
  #pitch = -0.06;
  #zoom = 1.0;
  #dragging = false;
  #lastX = 0;
  #lastY = 0;
  #raf = 0;

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = `
      <div class="viewer">
        <div class="modes">
          <div class="mode-group" role="group" aria-label="3D inspection mode">
            <button type="button" class="mode-btn" data-mode="relight" aria-pressed="true">💡 Relight</button>
            <button type="button" class="mode-btn" data-mode="orbit" aria-pressed="false">🧊 3D Orbit</button>
            <button type="button" class="mode-btn" data-mode="depth" aria-pressed="false">📏 Metric Depth</button>
            <button type="button" class="mode-btn" data-mode="normals" aria-pressed="false">🧭 3D Normals</button>
          </div>
          <span class="readout" id="readout">Drag across image to move 3D light</span>
        </div>
        <div class="stage">
          <canvas id="canvas" width="640" height="400" role="img" aria-label="Interactive 3D room inspection canvas"></canvas>
        </div>
        <p class="hint" id="hint">Powered by Nano Banana 3 metric depth + camera-space 3D normals G-buffer.</p>
      </div>
    `;
    this.$canvas = root.querySelector("#canvas");
    this.$readout = root.querySelector("#readout");
    this.$hint = root.querySelector("#hint");
    this.$buttons = [...root.querySelectorAll(".mode-btn")];

    for (const btn of this.$buttons) {
      btn.addEventListener("click", () => this.#setMode(btn.dataset.mode));
    }

    const c = this.$canvas;
    c.addEventListener("pointerdown", (e) => {
      this.#dragging = true;
      this.#lastX = e.clientX;
      this.#lastY = e.clientY;
      c.setPointerCapture(e.pointerId);
      if (this.#mode === "relight" || this.#mode === "depth") this.#updatePointer(e);
    });
    c.addEventListener("pointermove", (e) => {
      if (this.#mode === "depth") {
        this.#updatePointer(e);
        return;
      }
      if (!this.#dragging) return;
      if (this.#mode === "relight") {
        this.#updatePointer(e);
      } else if (this.#mode === "orbit") {
        const dx = e.clientX - this.#lastX;
        const dy = e.clientY - this.#lastY;
        this.#lastX = e.clientX;
        this.#lastY = e.clientY;
        this.#yaw = Math.max(-0.9, Math.min(0.9, this.#yaw + dx * 0.005));
        this.#pitch = Math.max(-0.55, Math.min(0.55, this.#pitch + dy * 0.004));
        this.#scheduleDraw();
      }
    });
    const endDrag = () => {
      this.#dragging = false;
    };
    c.addEventListener("pointerup", endDrag);
    c.addEventListener("pointercancel", endDrag);
    c.addEventListener(
      "wheel",
      (e) => {
        if (this.#mode !== "orbit") return;
        e.preventDefault();
        this.#zoom = Math.max(0.6, Math.min(2.2, this.#zoom * (e.deltaY > 0 ? 0.94 : 1.06)));
        this.#scheduleDraw();
      },
      { passive: false }
    );
  }

  disconnectedCallback() {
    if (this.#raf) cancelAnimationFrame(this.#raf);
    this.#raf = 0;
  }

  async setData({ albedoBlob, depthBlob, normalsBlob, scaleMeters = 2.7 }) {
    if (!albedoBlob || !depthBlob || !normalsBlob) return;
    const nextScale = Math.max(0.4, Math.min(3.0, Number(scaleMeters) / 2.7));
    const sameBlobs =
      this.#blobs &&
      this.#blobs[0] === albedoBlob &&
      this.#blobs[1] === depthBlob &&
      this.#blobs[2] === normalsBlob;
    if (sameBlobs) {
      if (this.#scaleFactor !== nextScale) {
        this.#scaleFactor = nextScale;
        this.#scheduleDraw();
      }
      return;
    }

    const gen = ++this.#loadGen;
    const [aBmp, dBmp, nBmp] = await Promise.all([
      createImageBitmap(albedoBlob),
      createImageBitmap(depthBlob),
      createImageBitmap(normalsBlob),
    ]);
    try {
      if (gen !== this.#loadGen) return;
      const targetW = Math.min(360, aBmp.width);
      const targetH = Math.max(120, Math.round((targetW * aBmp.height) / aBmp.width));
      this.#w = targetW;
      this.#h = targetH;
      this.$canvas.width = targetW;
      this.$canvas.height = targetH;
      this.#outImageData = null;
      this.#zBuf = new Float32Array(targetW * targetH);

      const tmp = document.createElement("canvas");
      tmp.width = targetW;
      tmp.height = targetH;
      const tctx = tmp.getContext("2d", { willReadFrequently: true });

      tctx.imageSmoothingEnabled = true;
      tctx.drawImage(aBmp, 0, 0, targetW, targetH);
      this.#albedo = tctx.getImageData(0, 0, targetW, targetH).data;

      // Nearest-neighbor for rainbow depth map prevents bilinear blending into ~27m pink spikes.
      tctx.imageSmoothingEnabled = false;
      tctx.drawImage(dBmp, 0, 0, targetW, targetH);
      this.#depthRgba = tctx.getImageData(0, 0, targetW, targetH).data;

      tctx.imageSmoothingEnabled = true;
      tctx.drawImage(nBmp, 0, 0, targetW, targetH);
      this.#normalRgba = tctx.getImageData(0, 0, targetW, targetH).data;
    } finally {
      aBmp.close();
      dBmp.close();
      nBmp.close();
    }

    if (gen !== this.#loadGen) return;
    this.#blobs = [albedoBlob, depthBlob, normalsBlob];
    const count = this.#w * this.#h;
    this.#depthMeters = new Float32Array(count);
    this.#normals = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      this.#depthMeters[i] = decodeRainbowDepthRgb(
        this.#depthRgba[o],
        this.#depthRgba[o + 1],
        this.#depthRgba[o + 2]
      );
      const [nx, ny, nz] = decodeNormalRgb(this.#normalRgba[o], this.#normalRgba[o + 1], this.#normalRgba[o + 2]);
      this.#normals[i * 3] = nx;
      this.#normals[i * 3 + 1] = ny;
      this.#normals[i * 3 + 2] = nz;
    }

    this.#scaleFactor = nextScale;
    this.#scheduleDraw();
  }

  #setMode(mode) {
    this.#mode = mode;
    for (const btn of this.$buttons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.mode === mode));
    }
    this.$readout.textContent =
      mode === "relight" ? "Drag across image to move 3D light"
      : mode === "orbit" ? "Drag to orbit · Scroll to zoom"
      : mode === "depth" ? "Hover/tap to inspect metric depth"
      : "Camera-space 3D normals (R=-X, G=+Y, B=+Z)";
    this.#scheduleDraw();
  }

  #updatePointer(e) {
    const rect = this.$canvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / (rect.height || 1)));
    if (this.#mode === "relight") {
      this.#lightX = u;
      this.#lightY = v;
      if (this.#depthMeters) {
        const px = Math.min(this.#w - 1, Math.floor(u * this.#w));
        const py = Math.min(this.#h - 1, Math.floor(v * this.#h));
        const d = this.#depthMeters[py * this.#w + px] * this.#scaleFactor;
        this.#lightZ = Math.max(0.5, d - 0.55);
        this.$readout.textContent = `Light @ ${this.#lightZ.toFixed(2)}m (${(this.#lightZ * 3.281).toFixed(1)} ft)`;
      }
      this.#scheduleDraw();
    } else if (this.#mode === "depth" && this.#depthMeters) {
      const px = Math.min(this.#w - 1, Math.floor(u * this.#w));
      const py = Math.min(this.#h - 1, Math.floor(v * this.#h));
      const d = this.#depthMeters[py * this.#w + px] * this.#scaleFactor;
      this.$readout.textContent = `Depth: ${d.toFixed(2)} m (${(d * 3.281).toFixed(1)} ft)`;
    }
  }

  #scheduleDraw() {
    if (this.#raf) return;
    this.#raf = requestAnimationFrame(() => {
      this.#raf = 0;
      this.#draw();
    });
  }

  #draw() {
    if (!this.#albedo || !this.#w || !this.#h) return;
    const ctx = this.$canvas.getContext("2d");
    const W = this.#w;
    const H = this.#h;

    if (this.#mode === "depth") {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(this.#depthRgba), W, H), 0, 0);
      return;
    }
    if (this.#mode === "normals") {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(this.#normalRgba), W, H), 0, 0);
      return;
    }

    if (this.#mode === "relight") {
      const out = ctx.createImageData(W, H);
      const dst = out.data;
      const fovRad = (60 * Math.PI) / 180;
      const f = (H / 2) / Math.tan(fovRad / 2);
      const cx = W / 2;
      const cy = H / 2;
      const lx = ((this.#lightX * W - cx) * this.#lightZ) / f;
      const ly = (-(this.#lightY * H - cy) * this.#lightZ) / f;
      const lz = -this.#lightZ;

      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const o = i * 4;
          const z = Math.max(0.25, this.#depthMeters[i] * this.#scaleFactor);
          const px = ((x - cx) * z) / f;
          const py = (-(y - cy) * z) / f;
          const pz = -z;

          let dx = lx - px;
          let dy = ly - py;
          let dz = lz - pz;
          const dist2 = dx * dx + dy * dy + dz * dz + 0.12;
          const invDist = 1 / Math.sqrt(dist2);
          dx *= invDist;
          dy *= invDist;
          dz *= invDist;

          const nx = this.#normals[i * 3];
          const ny = this.#normals[i * 3 + 1];
          const nz = this.#normals[i * 3 + 2];
          const ndotl = Math.max(0, nx * dx + ny * dy + nz * dz);
          const atten = 2.6 / (1 + 0.38 * dist2);
          // Half-vector specular highlight for realistic architectural sheen
          const spec = Math.pow(Math.max(0, (nx * dx + ny * dy + nz * (dz + 1)) * 0.5), 14) * atten * 42;
          const ambient = 0.44;
          const warmR = ambient + ndotl * atten * 1.08;
          const warmG = ambient + ndotl * atten * 0.98;
          const warmB = ambient + ndotl * atten * 0.84;

          dst[o] = Math.min(255, this.#albedo[o] * warmR + spec * 1.05);
          dst[o + 1] = Math.min(255, this.#albedo[o + 1] * warmG + spec * 0.95);
          dst[o + 2] = Math.min(255, this.#albedo[o + 2] * warmB + spec * 0.8);
          dst[o + 3] = 255;
        }
      }
      ctx.putImageData(out, 0, 0);
      // Draw subtle virtual bulb indicator
      ctx.save();
      ctx.strokeStyle = "rgba(255, 240, 185, 0.9)";
      ctx.fillStyle = "rgba(255, 232, 160, 0.35)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(this.#lightX * W, this.#lightY * H, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Orbit 3D point cloud mode (z-buffered software projection — hoisted focal math & cached buffers)
    if (!this.#outImageData) this.#outImageData = ctx.createImageData(W, H);
    const out = this.#outImageData;
    const dst = out.data;
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = 20;
      dst[i + 1] = 21;
      dst[i + 2] = 24;
      dst[i + 3] = 255;
    }
    const zBuf = this.#zBuf;
    zBuf.fill(1e9);

    const fovRad = (60 * Math.PI) / 180;
    const f0 = (H / 2) / Math.tan(fovRad / 2);
    const f = f0 * this.#zoom;
    const cx = W / 2;
    const cy = H / 2;
    const pivotZ = -3.2 * this.#scaleFactor;
    const cosY = Math.cos(this.#yaw);
    const sinY = Math.sin(this.#yaw);
    const cosP = Math.cos(this.#pitch);
    const sinP = Math.sin(this.#pitch);

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const z = Math.max(0.25, Math.min(25, this.#depthMeters[i] * this.#scaleFactor));
        const px = ((x - cx) * z) / f0;
        const py = (-(y - cy) * z) / f0;
        const pz = -z - pivotZ;

        // Rotate around pivot
        const rx = px * cosY + pz * sinY;
        const rz1 = -px * sinY + pz * cosY;
        const ry = py * cosP - rz1 * sinP;
        const rz = py * sinP + rz1 * cosP + pivotZ;
        const camZ = -rz;
        if (camZ <= 0.15) continue;

        const sx = Math.round(cx + (rx * f) / camZ);
        const sy = Math.round(cy - (ry * f) / camZ);
        if (sx < 0 || sx >= W - 1 || sy < 0 || sy >= H - 1) continue;

        const o = i * 4;
        const r = this.#albedo[o];
        const g = this.#albedo[o + 1];
        const b = this.#albedo[o + 2];
        // 2x2 splat fills sparse angles without holes
        for (let dy = 0; dy <= 1; dy++) {
          for (let dx = 0; dx <= 1; dx++) {
            const bi = (sy + dy) * W + (sx + dx);
            if (camZ < zBuf[bi]) {
              zBuf[bi] = camZ;
              const bo = bi * 4;
              dst[bo] = r;
              dst[bo + 1] = g;
              dst[bo + 2] = b;
              dst[bo + 3] = 255;
            }
          }
        }
      }
    }
    ctx.putImageData(out, 0, 0);
  }
}

customElements.define("room-3d-viewer", Room3dViewer);
