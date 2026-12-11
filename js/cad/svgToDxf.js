// js/cad/svgToDxf.js — Zero-dependency SVG → AutoCAD/Revit 2D DXF (R2000 / AC1015) converter.
//
// Takes editable layered SVG (`image/svg+xml`) from Nano Banana 3 `SVG_LAYERING` (with `<g>`
// layers, paths, shapes, and live `<text>`) and produces an ASCII `.dxf` file calibrated to
// real-world architectural units (meters, feet, or millimeters) with CAD Y-up coordinates.
// Works identically in the browser and in Bun unit tests (no DOMParser dependency).

const UNIT_CODES = {
  millimeters: { code: 4, mult: 1000 },
  meters: { code: 6, mult: 1 },
  feet: { code: 2, mult: 3.280839895 },
  inches: { code: 1, mult: 39.37007874 },
};

// Map common architectural layer names to conventional AutoCAD ACI colors.
function aciForLayer(name) {
  const n = name.toUpperCase();
  if (/WALL|STRUCT|SHELL|OUTLINE/.test(n)) return 7; // white/black
  if (/DOOR|WINDOW|GLAZ|OPEN/.test(n)) return 4; // cyan
  if (/FURN|SEAT|TABLE|SOFA|BED|CABIN/.test(n)) return 3; // green
  if (/LIGHT|CEIL|ELEC|RCP|FIXT/.test(n)) return 2; // yellow
  if (/DIM|TEXT|LABEL|ANNOT|TITLE|CALLOUT/.test(n)) return 5; // blue
  if (/PLANT|DECOR|RUG|ACCESS/.test(n)) return 6; // magenta
  return 8; // gray
}

function sanitizeLayer(raw) {
  const cleaned = String(raw || "0")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase()
    .slice(0, 31);
  return cleaned || "0";
}

function fmt(n) {
  return (Number.isFinite(n) ? n : 0).toFixed(4);
}

// 2D affine transform matrix [a, b, c, d, e, f] (SVG spec convention).
const IDENTITY = [1, 0, 0, 1, 0, 0];

function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function parseTransform(str) {
  if (!str) return IDENTITY;
  let m = IDENTITY;
  const re = /(translate|scale|rotate|matrix)\s*\(([^)]+)\)/gi;
  let match;
  while ((match = re.exec(str))) {
    const kind = match[1].toLowerCase();
    const nums = match[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((v) => !Number.isNaN(v));
    let t = IDENTITY;
    if (kind === "translate") {
      t = [1, 0, 0, 1, nums[0] || 0, nums[1] || 0];
    } else if (kind === "scale") {
      const sx = nums[0] ?? 1;
      const sy = nums[1] ?? sx;
      t = [sx, 0, 0, sy, 0, 0];
    } else if (kind === "rotate") {
      const rad = ((nums[0] || 0) * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      if (nums.length >= 3) {
        const [, cx, cy] = nums;
        t = mulMat(mulMat([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
      } else {
        t = [c, s, -s, c, 0, 0];
      }
    } else if (kind === "matrix" && nums.length === 6) {
      t = nums;
    }
    m = mulMat(m, t);
  }
  return m;
}

// Parse XML attributes from an opening tag string.
function parseAttrs(raw) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(raw))) {
    attrs[m[1]] = decodeXml(m[2] ?? m[3] ?? "");
  }
  return attrs;
}

function decodeXml(s) {
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

// Parse SVG path `d` attribute into one or more polylines (each { points: [[x,y]...], closed }).
function parsePathData(d) {
  const tokens = String(d || "").match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const subpaths = [];
  let cur = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let prevCtrl = null;
  let cmd = "";
  let i = 0;

  const num = () => Number(tokens[i++]) || 0;
  const hasNum = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]);

  const startSub = (px, py) => {
    if (cur && cur.points.length > 1) subpaths.push(cur);
    cur = { points: [[px, py]], closed: false };
    x = sx = px;
    y = sy = py;
  };
  const lineTo = (px, py) => {
    if (!cur) startSub(x, y);
    cur.points.push([px, py]);
    x = px;
    y = py;
  };

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();

    if (C === "M") {
      const nx = num() + (rel ? x : 0);
      const ny = num() + (rel ? y : 0);
      startSub(nx, ny);
      prevCtrl = null;
      while (hasNum()) {
        const lx = num() + (rel ? x : 0);
        const ly = num() + (rel ? y : 0);
        lineTo(lx, ly);
      }
      cmd = rel ? "l" : "L";
    } else if (C === "L") {
      while (hasNum()) lineTo(num() + (rel ? x : 0), num() + (rel ? y : 0));
      prevCtrl = null;
    } else if (C === "H") {
      while (hasNum()) lineTo(num() + (rel ? x : 0), y);
      prevCtrl = null;
    } else if (C === "V") {
      while (hasNum()) lineTo(x, num() + (rel ? y : 0));
      prevCtrl = null;
    } else if (C === "C") {
      while (hasNum()) {
        const x1 = num() + (rel ? x : 0);
        const y1 = num() + (rel ? y : 0);
        const x2 = num() + (rel ? x : 0);
        const y2 = num() + (rel ? y : 0);
        const x3 = num() + (rel ? x : 0);
        const y3 = num() + (rel ? y : 0);
        const x0 = x;
        const y0 = y;
        const steps = 10;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const u = 1 - t;
          const px = u ** 3 * x0 + 3 * u ** 2 * t * x1 + 3 * u * t ** 2 * x2 + t ** 3 * x3;
          const py = u ** 3 * y0 + 3 * u ** 2 * t * y1 + 3 * u * t ** 2 * y2 + t ** 3 * y3;
          lineTo(px, py);
        }
        prevCtrl = { kind: "C", x: x2, y: y2 };
      }
    } else if (C === "S") {
      while (hasNum()) {
        const x1 = prevCtrl?.kind === "C" ? 2 * x - prevCtrl.x : x;
        const y1 = prevCtrl?.kind === "C" ? 2 * y - prevCtrl.y : y;
        const x2 = num() + (rel ? x : 0);
        const y2 = num() + (rel ? y : 0);
        const x3 = num() + (rel ? x : 0);
        const y3 = num() + (rel ? y : 0);
        const x0 = x;
        const y0 = y;
        for (let s = 1; s <= 10; s++) {
          const t = s / 10;
          const u = 1 - t;
          lineTo(
            u ** 3 * x0 + 3 * u ** 2 * t * x1 + 3 * u * t ** 2 * x2 + t ** 3 * x3,
            u ** 3 * y0 + 3 * u ** 2 * t * y1 + 3 * u * t ** 2 * y2 + t ** 3 * y3
          );
        }
        prevCtrl = { kind: "C", x: x2, y: y2 };
      }
    } else if (C === "Q") {
      while (hasNum()) {
        const x1 = num() + (rel ? x : 0);
        const y1 = num() + (rel ? y : 0);
        const x2 = num() + (rel ? x : 0);
        const y2 = num() + (rel ? y : 0);
        const x0 = x;
        const y0 = y;
        for (let s = 1; s <= 8; s++) {
          const t = s / 8;
          const u = 1 - t;
          lineTo(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2);
        }
        prevCtrl = { kind: "Q", x: x1, y: y1 };
      }
    } else if (C === "T") {
      while (hasNum()) {
        const x1 = prevCtrl?.kind === "Q" ? 2 * x - prevCtrl.x : x;
        const y1 = prevCtrl?.kind === "Q" ? 2 * y - prevCtrl.y : y;
        const x2 = num() + (rel ? x : 0);
        const y2 = num() + (rel ? y : 0);
        const x0 = x;
        const y0 = y;
        for (let s = 1; s <= 8; s++) {
          const t = s / 8;
          const u = 1 - t;
          lineTo(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2);
        }
        prevCtrl = { kind: "Q", x: x1, y: y1 };
      }
    } else if (C === "A") {
      while (hasNum()) {
        const rx = Math.abs(num());
        const ry = Math.abs(num());
        const rot = num();
        // Handle compact SVG arc flags (e.g. "0180" -> large=0, sweep=1, ex=80)
        const flagTok = tokens[i] || "0";
        let large, sweep;
        if (/^[01]{2}/.test(flagTok) && flagTok.length >= 2) {
          i++;
          large = Number(flagTok[0]);
          sweep = Number(flagTok[1]);
          if (flagTok.length > 2) tokens.splice(i, 0, flagTok.slice(2));
        } else {
          large = num();
          const sTok = tokens[i] || "0";
          if (/^[01]/.test(sTok) && sTok.length > 1) {
            i++;
            sweep = Number(sTok[0]);
            tokens.splice(i, 0, sTok.slice(1));
          } else {
            sweep = num();
          }
        }
        const ex = num() + (rel ? x : 0);
        const ey = num() + (rel ? y : 0);
        for (const pt of sampleSvgArc(x, y, rx, ry, rot, large, sweep, ex, ey, 12)) {
          lineTo(pt[0], pt[1]);
        }
        prevCtrl = null;
      }
    } else if (C === "Z") {
      if (cur) {
        cur.closed = true;
        if (cur.points.length > 1) subpaths.push(cur);
        cur = null;
        x = sx;
        y = sy;
      }
      prevCtrl = null;
    } else {
      i++;
    }
  }
  if (cur && cur.points.length > 1) subpaths.push(cur);
  return subpaths;
}

// Convert SVG elliptical arc parameterization to center parameterization and sample points.
function sampleSvgArc(x1, y1, rx, ry, phiDeg, largeArc, sweep, x2, y2, steps = 12) {
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) return [[x2, y2]];
  const phi = (phiDeg * Math.PI) / 180;
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosP * dx + sinP * dy;
  const y1p = -sinP * dx + cosP * dy;
  let rx2 = rx * rx;
  let ry2 = ry * ry;
  const lam = (x1p * x1p) / rx2 + (y1p * y1p) / ry2;
  if (lam > 1) {
    const s = Math.sqrt(lam);
    rx *= s;
    ry *= s;
    rx2 = rx * rx;
    ry2 = ry * ry;
  }
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p);
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p || 1;
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(num / den);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2;
  const cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
    let a = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweep && dTheta < 0) dTheta += Math.PI * 2;
  const pts = [];
  for (let s = 1; s <= steps; s++) {
    const t = theta1 + (dTheta * s) / steps;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    pts.push([cx + cosP * rx * ct - sinP * ry * st, cy + sinP * rx * ct + cosP * ry * st]);
  }
  return pts;
}

// Convert an SVG string to an AutoCAD/Revit-compatible ASCII DXF string.
// opts: { widthMeters = 6.0, units = 'meters' | 'feet' | 'millimeters' | 'inches' }
export function svgToDxf(svgText, { widthMeters = 6.0, units = "meters" } = {}) {
  const unitSpec = UNIT_CODES[units] || UNIT_CODES.meters;
  const svg = String(svgText || "");

  // Extract viewBox or width/height from root <svg>.
  const svgTag = svg.match(/<svg\b([^>]*)>/i);
  const rootAttrs = parseAttrs(svgTag?.[1] || "");
  let vbX = 0;
  let vbY = 0;
  let vbW = Number.parseFloat(rootAttrs.width) || 1000;
  let vbH = Number.parseFloat(rootAttrs.height) || 750;
  if (rootAttrs.viewBox) {
    const vb = rootAttrs.viewBox.trim().split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) [vbX, vbY, vbW, vbH] = vb;
  }

  // Scale SVG units → target CAD units, flipping Y-down → Y-up.
  const scale = (widthMeters * unitSpec.mult) / vbW;
  const toCad = (px, py) => [(px - vbX) * scale, (vbY + vbH - py) * scale];

  const layers = new Set(["0"]);
  const entities = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const track = (x, y) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  const emitLine = (layer, x1, y1, x2, y2) => {
    layers.add(layer);
    track(x1, y1);
    track(x2, y2);
    entities.push(
      `0\nLINE\n8\n${layer}\n10\n${fmt(x1)}\n20\n${fmt(y1)}\n30\n0.0000\n11\n${fmt(x2)}\n21\n${fmt(y2)}\n31\n0.0000`
    );
  };

  // Emit DXF R12 (AC1009) POLYLINE/VERTEX/SEQEND — universally accepted by AutoCAD, Revit,
  // LibreCAD, and Blender without requiring strict AC1015 object handles or OBJECTS dictionaries.
  const emitPolyline = (layer, pts, closed = false) => {
    if (pts.length < 2) return;
    layers.add(layer);
    const lines = [
      "0",
      "POLYLINE",
      "8",
      layer,
      "66",
      "1",
      "70",
      closed ? "1" : "0",
    ];
    for (const [x, y] of pts) {
      track(x, y);
      lines.push("0", "VERTEX", "8", layer, "10", fmt(x), "20", fmt(y), "30", "0.0000");
    }
    lines.push("0", "SEQEND", "8", layer);
    entities.push(lines.join("\n"));
  };

  const emitCircle = (layer, cx, cy, r) => {
    if (r <= 0) return;
    layers.add(layer);
    track(cx - r, cy - r);
    track(cx + r, cy + r);
    entities.push(`0\nCIRCLE\n8\n${layer}\n10\n${fmt(cx)}\n20\n${fmt(cy)}\n30\n0.0000\n40\n${fmt(r)}`);
  };

  const emitText = (layer, x, y, height, text) => {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return;
    layers.add(layer);
    track(x, y);
    entities.push(
      `0\nTEXT\n8\n${layer}\n10\n${fmt(x)}\n20\n${fmt(y)}\n30\n0.0000\n40\n${fmt(Math.max(0.05 * unitSpec.mult, height))}\n1\n${clean}`
    );
  };

  // Walk XML tags sequentially, maintaining group layer + affine transform stacks.
  const stack = [{ layer: "0", mat: IDENTITY }];
  const tagRe = /<!--[\s\S]*?-->|<\/?([A-Za-z_:][\w:.-]*)([^>]*?)\/?>|([^<]+)/g;
  let inText = null;
  let inDefs = 0;
  let m;

  while ((m = tagRe.exec(svg))) {
    const [full, tagRaw, attrRaw, textNode] = m;
    if (full.startsWith("<!--")) continue;

    if (textNode !== undefined) {
      if (inText) {
        const piece = decodeXml(textNode);
        inText.content += inText.content && !/\s$/.test(inText.content) && !/^\s/.test(piece) ? ` ${piece}` : piece;
      }
      continue;
    }

    const tag = tagRaw.toLowerCase();
    const isClose = full.startsWith("</");
    const isSelfClose = full.endsWith("/>");

    if (tag === "defs" || tag === "style" || tag === "clippath" || tag === "mask" || tag === "symbol") {
      if (isClose) inDefs = Math.max(0, inDefs - 1);
      else if (!isSelfClose) inDefs++;
      continue;
    }
    if (inDefs > 0) continue;

    if (isClose) {
      if (tag === "text" && inText) {
        emitText(inText.layer, inText.x, inText.y, inText.h, inText.content);
        inText = null;
      }
      if (tag === "g" && stack.length > 1) stack.pop();
      continue;
    }

    const attrs = parseAttrs(attrRaw);
    const parent = stack[stack.length - 1];
    const localMat = attrs.transform ? mulMat(parent.mat, parseTransform(attrs.transform)) : parent.mat;
    // Only `<g>` groups define CAD layers (prevents individual `<path id="path_42">` from polluting LAYER table).
    const layer =
      tag === "g" && (attrs["inkscape:label"] || attrs["data-name"] || attrs.id)
        ? sanitizeLayer(attrs["inkscape:label"] || attrs["data-name"] || attrs.id)
        : parent.layer;

    if (tag === "g") {
      if (!isSelfClose) stack.push({ layer, mat: localMat });
      continue;
    }

    const xformCad = (px, py) => {
      const [tx, ty] = applyMat(localMat, px, py);
      return toCad(tx, ty);
    };

    if (tag === "line") {
      const [x1, y1] = xformCad(Number(attrs.x1) || 0, Number(attrs.y1) || 0);
      const [x2, y2] = xformCad(Number(attrs.x2) || 0, Number(attrs.y2) || 0);
      emitLine(layer, x1, y1, x2, y2);
    } else if (tag === "rect") {
      const rx = Number(attrs.x) || 0;
      const ry = Number(attrs.y) || 0;
      const rw = Number(attrs.width) || 0;
      const rh = Number(attrs.height) || 0;
      if (rw > 0 && rh > 0) {
        emitPolyline(
          layer,
          [xformCad(rx, ry), xformCad(rx + rw, ry), xformCad(rx + rw, ry + rh), xformCad(rx, ry + rh)],
          true
        );
      }
    } else if (tag === "circle") {
      const cx = Number(attrs.cx) || 0;
      const cy = Number(attrs.cy) || 0;
      const r = Number(attrs.r) || 0;
      const [tcx, tcy] = xformCad(cx, cy);
      const sx = Math.hypot(localMat[0], localMat[1]);
      emitCircle(layer, tcx, tcy, r * sx * scale);
    } else if (tag === "ellipse") {
      const cx = Number(attrs.cx) || 0;
      const cy = Number(attrs.cy) || 0;
      const rx = Number(attrs.rx) || 0;
      const ry = Number(attrs.ry) || 0;
      if (rx > 0 && ry > 0) {
        const pts = [];
        for (let k = 0; k < 24; k++) {
          const a = (k / 24) * Math.PI * 2;
          pts.push(xformCad(cx + rx * Math.cos(a), cy + ry * Math.sin(a)));
        }
        emitPolyline(layer, pts, true);
      }
    } else if (tag === "polygon" || tag === "polyline") {
      const nums = String(attrs.points || "")
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter((v) => !Number.isNaN(v));
      const pts = [];
      for (let k = 0; k + 1 < nums.length; k += 2) pts.push(xformCad(nums[k], nums[k + 1]));
      emitPolyline(layer, pts, tag === "polygon");
    } else if (tag === "path" && attrs.d) {
      for (const sub of parsePathData(attrs.d)) {
        emitPolyline(
          layer,
          sub.points.map(([px, py]) => xformCad(px, py)),
          sub.closed
        );
      }
    } else if (tag === "text") {
      const [tx, ty] = xformCad(Number(attrs.x) || 0, Number(attrs.y) || 0);
      const fs = Number.parseFloat(attrs["font-size"]) || 14;
      const sy = Math.hypot(localMat[2], localMat[3]);
      if (!isSelfClose) {
        inText = { layer, x: tx, y: ty, h: fs * sy * scale, content: "" };
      }
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = widthMeters * unitSpec.mult;
    maxY = (widthMeters * (vbH / vbW)) * unitSpec.mult;
  }

  const layerTable = [...layers]
    .map(
      (name) =>
        `0\nLAYER\n2\n${name}\n70\n0\n62\n${aciForLayer(name)}\n6\nCONTINUOUS`
    )
    .join("\n");

  return [
    "0",
    "SECTION",
    "2",
    "HEADER",
    "9",
    "$ACADVER",
    "1",
    "AC1009",
    "9",
    "$INSUNITS",
    "70",
    String(unitSpec.code),
    "9",
    "$EXTMIN",
    "10",
    fmt(minX),
    "20",
    fmt(minY),
    "30",
    "0.0000",
    "9",
    "$EXTMAX",
    "10",
    fmt(maxX),
    "20",
    fmt(maxY),
    "30",
    "0.0000",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "TABLES",
    "0",
    "TABLE",
    "2",
    "LAYER",
    "70",
    String(layers.size),
    layerTable,
    "0",
    "ENDTAB",
    "0",
    "ENDSEC",
    "0",
    "SECTION",
    "2",
    "ENTITIES",
    ...entities,
    "0",
    "ENDSEC",
    "0",
    "EOF",
    "",
  ].join("\n");
}
