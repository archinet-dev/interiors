// js/cad/layerAlign.js — zero-dependency optical registration for Nano Banana 3 RGBA layers (Pass 16).
//
// Even with high thinking and exact aspect ratios, generative layer decomposition can occasionally
// re-center or enlarge a single-subject foreground layer (e.g., enlarging an isolated sofa by ~1.3x).
// Because we have the ground-truth original photo in the browser, we measure each foreground layer's
// match against the original over a compact analysis grid (longest side 200px) using coarse-to-fine
// (scale, dx, dy) search with an exterior boundary halo to prevent shrink-into-interior collapse.
// Already-aligned or non-transparent layers are left completely untouched (zero resampling loss).

// Pure pixel-buffer registration solver (exported for deterministic Bun unit tests).
// `origRgba` and `layerRgba` are Uint8ClampedArray/Uint8Array of length w * h * 4.
// Returns { applied, scale, dx, dy, cx, cy, errIdentity, errBest }.
export function findBestLayerTransform(origRgba, layerRgba, w, h, opts = {}) {
  const maxSamples = opts.maxSamples ?? 360;
  const maxHalo = opts.maxHalo ?? 180;
  const allowScale = opts.allowScale !== false;

  // 1) Collect opaque foreground pixels + bounding centroid.
  const opaque = [];
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (layerRgba[idx + 3] > 160) {
        opaque.push(x, y, layerRgba[idx], layerRgba[idx + 1], layerRgba[idx + 2]);
        sumX += x;
        sumY += y;
      }
    }
  }
  const nOpaque = opaque.length / 5;
  // Bail out on empty layers OR nearly-opaque non-transparent layers (never shrink an opaque frame).
  if (nOpaque < 24 || nOpaque / (w * h) > 0.88) {
    return { applied: false, scale: 1, dx: 0, dy: 0, cx: w / 2, cy: h / 2, errIdentity: 0, errBest: 0 };
  }
  const cx = sumX / nOpaque;
  const cy = sumY / nOpaque;

  // Evenly subsample opaque points for fast scoring (<20ms per layer).
  const stride = Math.max(1, Math.floor(nOpaque / maxSamples));
  const samples = [];
  for (let i = 0; i < nOpaque; i += stride) {
    const o = i * 5;
    samples.push([opaque[o] - cx, opaque[o + 1] - cy, opaque[o + 2], opaque[o + 3], opaque[o + 4]]);
  }

  // Collect tight exterior halo pixels (transparent pixels 3px outside an opaque pixel) paired
  // with that inner opaque pixel's RGB. Prevents shrinking a solid-colored sofa into its own interior.
  const haloRaw = [];
  const haloOffset = 3;
  for (let y = haloOffset; y < h - haloOffset; y += 2) {
    for (let x = haloOffset; x < w - haloOffset; x += 2) {
      const idx = (y * w + x) * 4;
      if (layerRgba[idx + 3] >= 25) continue;
      let innerIdx = -1;
      if (layerRgba[((y * w + (x - haloOffset)) << 2) + 3] > 180) innerIdx = (y * w + (x - haloOffset)) << 2;
      else if (layerRgba[((y * w + (x + haloOffset)) << 2) + 3] > 180) innerIdx = (y * w + (x + haloOffset)) << 2;
      else if (layerRgba[(((y - haloOffset) * w + x) << 2) + 3] > 180) innerIdx = ((y - haloOffset) * w + x) << 2;
      else if (layerRgba[(((y + haloOffset) * w + x) << 2) + 3] > 180) innerIdx = ((y + haloOffset) * w + x) << 2;
      if (innerIdx >= 0) {
        haloRaw.push([
          x - cx,
          y - cy,
          layerRgba[innerIdx],
          layerRgba[innerIdx + 1],
          layerRgba[innerIdx + 2],
        ]);
      }
    }
  }
  const haloStride = Math.max(1, Math.floor(haloRaw.length / maxHalo));
  const halos = [];
  for (let i = 0; i < haloRaw.length; i += haloStride) halos.push(haloRaw[i]);

  // Evaluate pure RGB match error over opaque foreground pixels.
  const scoreRgb = (scale, dx, dy) => {
    let err = 0;
    let cnt = 0;
    let oob = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const ox = Math.round(cx + s[0] * scale + dx);
      const oy = Math.round(cy + s[1] * scale + dy);
      if (ox < 0 || ox >= w || oy < 0 || oy >= h) {
        oob++;
        continue;
      }
      const oidx = (oy * w + ox) << 2;
      err +=
        Math.abs(origRgba[oidx] - s[2]) +
        Math.abs(origRgba[oidx + 1] - s[3]) +
        Math.abs(origRgba[oidx + 2] - s[4]);
      cnt++;
    }
    if (cnt < samples.length * 0.7) return 999;
    return err / (cnt * 3) + (oob / samples.length) * 60;
  };

  // Combined objective: RGB match + exterior halo contrast penalty (penalizes shrinking inside object).
  const scoreTotal = (scale, dx, dy) => {
    const rgbErr = scoreRgb(scale, dx, dy);
    if (rgbErr >= 900 || !halos.length) return rgbErr;
    let haloOverlap = 0;
    let haloCnt = 0;
    for (let i = 0; i < halos.length; i++) {
      const hl = halos[i];
      const ox = Math.round(cx + hl[0] * scale + dx);
      const oy = Math.round(cy + hl[1] * scale + dy);
      if (ox < 0 || ox >= w || oy < 0 || oy >= h) continue;
      const oidx = (oy * w + ox) << 2;
      const d =
        (Math.abs(origRgba[oidx] - hl[2]) +
          Math.abs(origRgba[oidx + 1] - hl[3]) +
          Math.abs(origRgba[oidx + 2] - hl[4])) /
        3;
      if (d < 20) haloOverlap += (20 - d) / 20;
      haloCnt++;
    }
    const haloPenalty = haloCnt > 0 ? (haloOverlap / haloCnt) * 28 : 0;
    return rgbErr + haloPenalty;
  };

  const errIdentity = scoreRgb(1, 0, 0);
  const totalIdentity = scoreTotal(1, 0, 0);

  // Fast exit: if identity RGB error is already ultra-low (< 6 / 255), layer is already pixel-locked.
  if (errIdentity < 6.0) {
    return { applied: false, scale: 1, dx: 0, dy: 0, cx, cy, errIdentity, errBest: errIdentity };
  }

  // Stage 1: Coarse search over scale + (dx, dy) with per-axis step and basin-separated peaks.
  const maxDx = Math.max(10, Math.round(w * 0.16));
  const maxDy = Math.max(10, Math.round(h * 0.16));
  const coarseStepX = Math.max(3, Math.round(w / 44));
  const coarseStepY = Math.max(3, Math.round(h / 44));
  const scales = allowScale
    ? [0.62, 0.68, 0.74, 0.80, 0.86, 0.92, 0.96, 1.0, 1.05, 1.12, 1.20]
    : [1.0];

  const topPeaks = [{ scale: 1, dx: 0, dy: 0, score: totalIdentity }];
  const recordPeak = (scale, dx, dy, score) => {
    // Merge with an existing nearby peak to preserve basin diversity and avoid redundant Stage 2 work.
    for (let i = 0; i < topPeaks.length; i++) {
      const p = topPeaks[i];
      if (
        Math.abs(p.scale - scale) < 0.04 &&
        Math.abs(p.dx - dx) <= coarseStepX &&
        Math.abs(p.dy - dy) <= coarseStepY
      ) {
        if (score < p.score) {
          topPeaks[i] = { scale, dx, dy, score };
          topPeaks.sort((a, b) => a.score - b.score);
        }
        return;
      }
    }
    if (topPeaks.length < 3 || score < topPeaks[topPeaks.length - 1].score) {
      topPeaks.push({ scale, dx, dy, score });
      topPeaks.sort((a, b) => a.score - b.score);
      if (topPeaks.length > 3) topPeaks.pop();
    }
  };

  for (const s of scales) {
    for (let dy = -maxDy; dy <= maxDy; dy += coarseStepY) {
      for (let dx = -maxDx; dx <= maxDx; dx += coarseStepX) {
        recordPeak(s, dx, dy, scoreTotal(s, dx, dy));
      }
    }
  }

  // Stage 2: Fine search around distinct coarse peaks (step 1px, scale step 0.015).
  let best = { scale: 1, dx: 0, dy: 0, score: totalIdentity };
  for (const peak of topPeaks) {
    const sMin = allowScale ? Math.max(0.55, peak.scale - 0.045) : 1.0;
    const sMax = allowScale ? Math.min(1.28, peak.scale + 0.045) : 1.0;
    const sStep = allowScale ? 0.015 : 1.0;
    for (let s = sMin; s <= sMax + 1e-6; s += sStep) {
      const sc = allowScale ? Math.round(s * 1000) / 1000 : 1.0;
      for (let dy = peak.dy - coarseStepY; dy <= peak.dy + coarseStepY; dy++) {
        for (let dx = peak.dx - coarseStepX; dx <= peak.dx + coarseStepX; dx++) {
          const scVal = scoreTotal(sc, dx, dy);
          if (scVal < best.score) best = { scale: sc, dx, dy, score: scVal };
        }
      }
    }
  }

  const errBest = scoreRgb(best.scale, best.dx, best.dy);
  const meaningfulMove = Math.abs(best.scale - 1) >= 0.015 || Math.hypot(best.dx, best.dy) >= 1.5;
  const rgbImproved = errIdentity - errBest >= 4.0 && errBest <= errIdentity * 0.84;
  const totalImproved = best.score <= totalIdentity * 0.88;

  if (!meaningfulMove || !rgbImproved || !totalImproved) {
    return { applied: false, scale: 1, dx: 0, dy: 0, cx, cy, errIdentity, errBest: errIdentity };
  }

  return {
    applied: true,
    scale: best.scale,
    dx: best.dx,
    dy: best.dy,
    cx,
    cy,
    errIdentity,
    errBest,
  };
}

// Warp a full-resolution ImageBitmap using the discovered analysis-space transform and export a PNG Blob.
async function warpLayerBitmap(bmp, fullW, fullH, { scale, dx, dy, cx, cy }, aw, ah) {
  const sx = fullW / aw;
  const sy = fullH / ah;
  const cxFull = cx * sx;
  const cyFull = cy * sy;
  const dxFull = dx * sx;
  const dyFull = dy * sy;

  const canvas = document.createElement("canvas");
  canvas.width = fullW;
  canvas.height = fullH;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, fullW, fullH);
    ctx.save();
    ctx.translate(cxFull + dxFull, cyFull + dyFull);
    ctx.scale(scale, scale);
    ctx.translate(-cxFull, -cyFull);
    ctx.drawImage(bmp, 0, 0, fullW, fullH);
    ctx.restore();
    return await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function rasterizeToRgba(bmp, w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  try {
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  } finally {
    c.width = 0;
    c.height = 0;
  }
}

const yieldFrame = () => new Promise((resolve) => setTimeout(resolve, 0));

// Automatically align decomposed RGBA layers (Layers 1..N) against the original room image.
// Decodes and closes ImageBitmaps one at a time to keep peak GPU RAM low, and yields between
// layers so no main-thread task exceeds the 50ms budget.
export async function alignDecomposedLayers(originalBlob, layers) {
  if (!originalBlob || !layers?.length || typeof createImageBitmap !== "function") return layers;
  try {
    // Determine target full-canvas dimensions from Layer 0 (or first valid layer).
    const refBlob = layers.find((l) => l.blob)?.blob || originalBlob;
    let fullW, fullH;
    const refBmp = await createImageBitmap(refBlob);
    try {
      fullW = refBmp.width;
      fullH = refBmp.height;
    } finally {
      refBmp.close();
    }

    // Bound the LONGEST side to 200px so portrait/panoramic ratios stay fast (<20ms/layer).
    const maxDim = 200;
    const aw = fullW >= fullH ? maxDim : Math.max(48, Math.round((maxDim * fullW) / fullH));
    const ah = fullH >= fullW ? maxDim : Math.max(48, Math.round((maxDim * fullH) / fullW));

    let origPx;
    const origBmp = await createImageBitmap(originalBlob);
    try {
      origPx = rasterizeToRgba(origBmp, aw, ah);
    } finally {
      origBmp.close();
    }
    if (!origPx) return layers;

    const out = [];
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      if (!layer.blob || i === 0) {
        out.push(layer);
        continue;
      }
      await yieldFrame(); // keep main-thread tasks < 50ms
      const bmp = await createImageBitmap(layer.blob);
      try {
        const layerPx = rasterizeToRgba(bmp, aw, ah);
        if (!layerPx) {
          out.push(layer);
          continue;
        }
        const tf = findBestLayerTransform(origPx, layerPx, aw, ah, { allowScale: true });
        if (!tf.applied) {
          out.push(layer);
          continue;
        }
        const warpedBlob = await warpLayerBitmap(bmp, fullW, fullH, tf, aw, ah);
        if (!warpedBlob) {
          out.push(layer);
          continue;
        }
        const dxFullPx = Math.round((tf.dx / aw) * fullW);
        const dyFullPx = Math.round((tf.dy / ah) * fullH);
        console.log(
          `[layerAlign] Layer ${layer.index} auto-aligned: scale=${tf.scale.toFixed(3)} dx=${dxFullPx}px dy=${dyFullPx}px (err ${tf.errIdentity.toFixed(1)} -> ${tf.errBest.toFixed(1)})`
        );
        out.push({
          ...layer,
          blob: warpedBlob,
          alignment: { applied: true, scale: tf.scale, dxPx: dxFullPx, dyPx: dyFullPx },
        });
      } finally {
        bmp.close();
      }
    }
    return out;
  } catch (err) {
    console.warn("[layerAlign] auto-alignment skipped:", err?.message || err);
    return layers;
  }
}
