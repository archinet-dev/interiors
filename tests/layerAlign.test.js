import { describe, expect, test } from "bun:test";
import { findBestLayerTransform } from "../js/cad/layerAlign.js";

// Helper: synthesize an RGBA buffer with a distinct patterned foreground rectangle (e.g. a sofa).
function makeBuffer(w, h, fillRgba = [230, 225, 215, 255]) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = fillRgba[0];
    buf[i * 4 + 1] = fillRgba[1];
    buf[i * 4 + 2] = fillRgba[2];
    buf[i * 4 + 3] = fillRgba[3];
  }
  return buf;
}

// Draw a multi-tone patterned rectangle (unique texture so alignment has a sharp unique minimum).
function drawPatternRect(buf, w, h, rx, ry, rw, rh) {
  const x0 = Math.max(0, Math.round(rx));
  const y0 = Math.max(0, Math.round(ry));
  const x1 = Math.min(w, Math.round(rx + rw));
  const y1 = Math.min(h, Math.round(ry + rh));
  for (let y = y0; y < y1; y++) {
    const v = (y - ry) / rh;
    for (let x = x0; x < x1; x++) {
      const u = (x - rx) / rw;
      const idx = (y * w + x) * 4;
      buf[idx] = Math.round(180 + 60 * u);
      buf[idx + 1] = Math.round(55 + 90 * v);
      buf[idx + 2] = Math.round(40 + 120 * Math.abs(u - 0.5));
      buf[idx + 3] = 255;
    }
  }
}

describe("Pass 16: Optical RGBA layer auto-registration (layerAlign)", () => {
  test("leaves an already-aligned foreground layer untouched (applied=false)", () => {
    const w = 160, h = 120;
    const orig = makeBuffer(w, h, [235, 230, 220, 255]);
    const layer = makeBuffer(w, h, [0, 0, 0, 0]);
    drawPatternRect(orig, w, h, 40, 45, 80, 40);
    drawPatternRect(layer, w, h, 40, 45, 80, 40);

    const res = findBestLayerTransform(orig, layer, w, h);
    expect(res.applied).toBe(false);
    expect(res.scale).toBe(1);
    expect(res.dx).toBe(0);
    expect(res.dy).toBe(0);
  });

  test("recovers exact translation on a shifted foreground layer", () => {
    const w = 160, h = 120;
    const orig = makeBuffer(w, h, [235, 230, 220, 255]);
    const layer = makeBuffer(w, h, [0, 0, 0, 0]);
    // Original sofa at (40, 45); NB3 shifted it to (54, 35) -> needs dx=-14, dy=+10
    drawPatternRect(orig, w, h, 40, 45, 80, 40);
    drawPatternRect(layer, w, h, 54, 35, 80, 40);

    const res = findBestLayerTransform(orig, layer, w, h);
    expect(res.applied).toBe(true);
    expect(Math.abs(res.scale - 1.0)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(res.dx - -14)).toBeLessThanOrEqual(2);
    expect(Math.abs(res.dy - 10)).toBeLessThanOrEqual(2);
    expect(res.errBest).toBeLessThan(res.errIdentity * 0.25);
  });

  test("recovers exact inverse scale + shift when NB3 enlarges a single-object layer by 1.35x", () => {
    const w = 160, h = 120;
    const orig = makeBuffer(w, h, [235, 230, 220, 255]);
    const layer = makeBuffer(w, h, [0, 0, 0, 0]);
    // Original sofa: width 64, height 32 centered at (80, 70) -> rect (48, 54, 64, 32)
    // Enlarged 1.35x & shifted slightly: width 86, height 43 centered at (86, 66) -> rect (43, 44.5, 86, 43)
    drawPatternRect(orig, w, h, 48, 54, 64, 32);
    drawPatternRect(layer, w, h, 43, 45, 86, 43);

    const res = findBestLayerTransform(orig, layer, w, h);
    expect(res.applied).toBe(true);
    // Inverse scale should be ~ 1 / 1.35 = 0.74
    expect(res.scale).toBeGreaterThan(0.69);
    expect(res.scale).toBeLessThan(0.80);
    expect(res.errBest).toBeLessThan(res.errIdentity * 0.3);
  });

  test("handles solid-color enlarged sofa without collapsing scale too small (halo guard)", () => {
    const w = 160, h = 120;
    const orig = makeBuffer(w, h, [238, 234, 226, 255]);
    const layer = makeBuffer(w, h, [0, 0, 0, 0]);
    const fillSolid = (buf, rx, ry, rw, rh) => {
      for (let y = Math.round(ry); y < Math.round(ry + rh); y++) {
        for (let x = Math.round(rx); x < Math.round(rx + rw); x++) {
          const i = (y * w + x) * 4;
          buf[i] = 185; buf[i + 1] = 74; buf[i + 2] = 52; buf[i + 3] = 255;
        }
      }
    };
    // Solid terracotta sofa: original 64x28 at (48, 56), enlarged 1.33x to 85x37 at (37, 51)
    fillSolid(orig, 48, 56, 64, 28);
    fillSolid(layer, 37, 51, 85, 37);

    const res = findBestLayerTransform(orig, layer, w, h);
    expect(res.applied).toBe(true);
    // True inverse scale is ~0.75; without halo guard it would collapse to 0.55!
    expect(res.scale).toBeGreaterThan(0.70);
    expect(res.scale).toBeLessThan(0.81);
    expect(res.errBest).toBeLessThan(8);
  });

  test("bails cleanly on empty transparent or full-opaque layers without warping", () => {
    const w = 120, h = 160; // portrait 3:4
    const orig = makeBuffer(w, h, [235, 230, 220, 255]);
    drawPatternRect(orig, w, h, 25, 60, 70, 40);

    const empty = makeBuffer(w, h, [0, 0, 0, 0]);
    expect(findBestLayerTransform(orig, empty, w, h).applied).toBe(false);

    // Full-opaque layer shifted slightly must NOT shrink inward and create transparent borders
    const fullOpaque = makeBuffer(w, h, [235, 230, 220, 255]);
    drawPatternRect(fullOpaque, w, h, 35, 70, 70, 40);
    expect(findBestLayerTransform(orig, fullOpaque, w, h).applied).toBe(false);
  });

  test("works cleanly on portrait 9:16 dimensions within fast time budget", () => {
    const w = 112, h = 200;
    const orig = makeBuffer(w, h, [230, 226, 218, 255]);
    const layer = makeBuffer(w, h, [0, 0, 0, 0]);
    drawPatternRect(orig, w, h, 22, 95, 66, 36);
    drawPatternRect(layer, w, h, 14, 80, 82, 45); // enlarged ~1.24x and shifted

    const t0 = performance.now();
    const res = findBestLayerTransform(orig, layer, w, h);
    const dt = performance.now() - t0;
    expect(res.applied).toBe(true);
    expect(res.scale).toBeGreaterThan(0.74);
    expect(res.scale).toBeLessThan(0.87);
    expect(dt).toBeLessThan(50);
  });
});
