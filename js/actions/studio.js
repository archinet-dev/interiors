// actions/studio.js — Architectural Drawings, Layer Decomposition & 3D/Blender/CAD exports (Passes 12 & 13).
//
// All side-effectful API calls and file downloads for the Studio dialog live here so components
// never mutate state directly or call apiClient directly.

import { getState, setState } from "../state.js";
import {
  generateLayeredDrawing,
  generateArchitecturalNotes,
  decomposeRoomLayers,
  generatePerceptionMap,
} from "../apiClient.js";
import { svgToDxf } from "../cad/svgToDxf.js";
import {
  decodePerceptionBuffers,
  buildDisplacedMesh,
  meshToObj,
  meshToMtl,
  meshToPly,
  meshToGlb,
  generateBlenderScript,
} from "../cad/perception3d.js";
import { trackEvent } from "../analytics.js";
import { logError, formatUserError } from "../logger.js";

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function setStudioTab(tab) {
  setState({ studioTab: tab });
}

export function setInspectorTab(tab) {
  setState({ inspectorTab: tab });
}

export function dismissLayerPrompt() {
  setState({ layerPromptDismissed: true });
}

export function setCanvasViewMode(mode) {
  const { studioLayers } = getState();
  if ((mode === "layers" || mode === "exploded") && !studioLayers.length) return;
  setState({ canvasViewMode: mode, comparing: false });
}

export function setStudioScaleMeters(meters) {
  const val = Math.max(1.8, Math.min(12.0, Number(meters) || 2.7));
  setState({ studioScaleMeters: val });
}

let studioJobGen = 0;

export function clearStudioOutputs() {
  studioJobGen++;
  setState({
    studioBusy: false,
    studioDrawing: null,
    studioLayers: [],
    studio3d: null,
    studioStatus: "",
    canvasViewMode: "photo",
    layerPromptDismissed: false,
    agentActivity: null,
  });
}

// --- Pass 12: Architectural Drawings (NB3 SVG_LAYERING + Gemini 4 Hydrogen specs) ---

export async function runArchitecturalDrawing(kind = "floor-plan", { source = "ui" } = {}) {
  const { activeImage, studioBusy, editingInFlight, thinkingLevel, studioScaleMeters } = getState();
  if (studioBusy || editingInFlight) return false;
  if (!activeImage) {
    setState({ error: "Add a room photo first before generating architectural drawings." });
    return false;
  }

  const jobGen = ++studioJobGen;
  setState({
    studioBusy: true,
    studioTab: "drawings",
    inspectorTab: "studio",
    studioStatus: "Generating layered vector drawing + architectural specifications…",
    agentActivity: {
      action: "drawing",
      label: `Drafting ${kind.replace("-", " ")} (SVG + DXF)…`,
      source,
      ts: Date.now(),
    },
    error: null,
  });
  try {
    const [drawing, specs] = await Promise.all([
      generateLayeredDrawing(activeImage, kind, { thinkingLevel, scaleMeters: studioScaleMeters }),
      generateArchitecturalNotes(activeImage, { scaleMeters: studioScaleMeters }).catch(() => null),
    ]);
    if (jobGen !== studioJobGen || getState().activeImage !== activeImage) return false; // room changed while generating
    setState({
      studioDrawing: { ...drawing, specs, ts: Date.now() },
      studioStatus: `${drawing.label} ready — export as SVG, AutoCAD DXF, PNG, or Print Sheet.`,
    });
    trackEvent("studio_drawing_generated", { kind, has_svg: Boolean(drawing.svgText) });
    return true;
  } catch (err) {
    if (jobGen !== studioJobGen) return false;
    logError("studio.drawing", err, { kind });
    setState({ error: `Drawing generation failed: ${formatUserError(err)}`, studioStatus: "" });
    return false;
  } finally {
    if (jobGen === studioJobGen) setState({ studioBusy: false, agentActivity: null });
  }
}

export function downloadDrawingSvg() {
  const { studioDrawing } = getState();
  if (!studioDrawing?.svgText) {
    setState({ error: "No editable SVG available — generate a drawing first." });
    return;
  }
  const blob = new Blob([studioDrawing.svgText], { type: "image/svg+xml;charset=utf-8" });
  triggerDownload(blob, `room-${studioDrawing.kind}-${Date.now()}.svg`);
  trackEvent("studio_drawing_exported", { format: "svg", kind: studioDrawing.kind });
}

export function downloadDrawingDxf(units = "meters") {
  const { studioDrawing, studioScaleMeters } = getState();
  if (!studioDrawing?.svgText) {
    setState({ error: "Generate a vector drawing first to export AutoCAD / Revit DXF." });
    return;
  }
  const widthMeters =
    Number(studioDrawing.specs?.estimatedWidthMeters) || Math.max(3.5, studioScaleMeters * 1.9);
  const dxf = svgToDxf(studioDrawing.svgText, { widthMeters, units });
  const blob = new Blob([dxf], { type: "application/dxf;charset=utf-8" });
  triggerDownload(blob, `room-${studioDrawing.kind}-${units}-${Date.now()}.dxf`);
  trackEvent("studio_drawing_exported", { format: "dxf", units, kind: studioDrawing.kind });
}

export function downloadDrawingPng() {
  const { studioDrawing } = getState();
  if (!studioDrawing?.pngBlob) {
    setState({ error: "No PNG preview available — generate a drawing first." });
    return;
  }
  triggerDownload(studioDrawing.pngBlob, `room-${studioDrawing.kind}-${Date.now()}.png`);
  trackEvent("studio_drawing_exported", { format: "png", kind: studioDrawing.kind });
}

// Open a clean, printable Architectural Title-Block Sheet (saveable to PDF via browser Print).
// Uses safe DOM construction (no innerHTML on untrusted text — constraint H3) and revokes all
// created Blob URLs when the print tab closes.
export function printArchitecturalSheet() {
  const { activeImage, studioDrawing, studioScaleMeters } = getState();
  if (!studioDrawing) {
    setState({ error: "Generate a drawing first to print an architectural sheet." });
    return;
  }
  // Note: passing "noopener,noreferrer" forces window.open to return null per HTML spec, which
  // prevents writing the print document. Open same-origin about:blank and null opener after setup.
  const win = window.open("", "_blank");
  if (!win) {
    setState({ error: "Pop-up blocked — allow pop-ups to open the printable architectural sheet." });
    return;
  }
  const sheetUrls = [];
  const revokeAll = () => {
    for (const u of sheetUrls) URL.revokeObjectURL(u);
    sheetUrls.length = 0;
  };
  win.addEventListener("pagehide", revokeAll, { once: true });
  win.addEventListener("beforeunload", revokeAll, { once: true });

  const doc = win.document;
  doc.title = `${studioDrawing.label} — Architectural Sheet`;
  const style = doc.createElement("style");
  style.textContent = `
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; font: 13px/1.45 "IBM Plex Sans", system-ui, sans-serif; color: #1d1d1b; background: #fff; }
    .sheet { max-width: 1080px; margin: 0 auto; border: 2px solid #1d1d1b; padding: 18px; display: grid; gap: 16px; }
    .hero { display: grid; grid-template-columns: 1.55fr 1fr; gap: 16px; align-items: start; }
    .box { border: 1px solid #999; padding: 10px; background: #fafafa; }
    .box img { width: 100%; height: auto; display: block; object-fit: contain; max-height: 460px; }
    h1 { margin: 0; font-size: 18px; letter-spacing: 0.04em; text-transform: uppercase; }
    h2 { margin: 0 0 8px; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #555; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #bbb; padding: 5px 7px; text-align: left; }
    th { background: #efefef; }
    .titleblock { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 12px; border-top: 2px solid #1d1d1b; padding-top: 10px; font-family: ui-monospace, monospace; font-size: 11px; }
    .print-bar { max-width: 1080px; margin: 0 auto 12px; display: flex; justify-content: flex-end; gap: 8px; }
    .print-bar button { padding: 8px 14px; font-weight: 600; cursor: pointer; }
    @media print { .print-bar { display: none; } body { padding: 0; } }
  `;
  doc.head.append(style);

  const bar = doc.createElement("div");
  bar.className = "print-bar";
  const printBtn = doc.createElement("button");
  printBtn.type = "button";
  printBtn.textContent = "🖨 Print / Save as PDF";
  printBtn.addEventListener("click", () => win.print());
  bar.append(printBtn);

  const sheet = doc.createElement("div");
  sheet.className = "sheet";

  const hero = doc.createElement("div");
  hero.className = "hero";

  const drawBox = doc.createElement("div");
  drawBox.className = "box";
  const dh2 = doc.createElement("h2");
  dh2.textContent = studioDrawing.label;
  const drawImg = doc.createElement("img");
  const drawBlob = studioDrawing.svgText
    ? new Blob([studioDrawing.svgText], { type: "image/svg+xml" })
    : studioDrawing.pngBlob;
  if (drawBlob) {
    const drawUrl = URL.createObjectURL(drawBlob);
    sheetUrls.push(drawUrl);
    drawImg.src = drawUrl;
  }
  drawImg.alt = studioDrawing.label;
  drawBox.append(dh2, drawImg);

  const refBox = doc.createElement("div");
  refBox.className = "box";
  const rh2 = doc.createElement("h2");
  rh2.textContent = "Design Visualization";
  const roomImg = doc.createElement("img");
  if (activeImage) {
    const roomUrl = URL.createObjectURL(activeImage);
    sheetUrls.push(roomUrl);
    roomImg.src = roomUrl;
  }
  roomImg.alt = "Room visualization";
  refBox.append(rh2, roomImg);
  if (studioDrawing.specs?.styleSummary) {
    const p = doc.createElement("p");
    p.style.margin = "8px 0 0";
    p.textContent = studioDrawing.specs.styleSummary;
    refBox.append(p);
  }
  hero.append(drawBox, refBox);
  sheet.append(hero);

  const specs = studioDrawing.specs;
  if (specs?.ffeSchedule?.length || specs?.finishes?.length) {
    const sched = doc.createElement("div");
    const sh2 = doc.createElement("h2");
    sh2.textContent = "FF&E & Finish Schedule (Estimated)";
    sched.append(sh2);
    const tbl = doc.createElement("table");
    const thead = doc.createElement("thead");
    const hr = doc.createElement("tr");
    for (const col of ["Code / Surface", "Item / Specification", "Material / Finish", "Approx. Dimensions"]) {
      const th = doc.createElement("th");
      th.textContent = col;
      hr.append(th);
    }
    thead.append(hr);
    tbl.append(thead);
    const tbody = doc.createElement("tbody");
    for (const f of specs.finishes || []) {
      const tr = doc.createElement("tr");
      for (const v of [f.surface || "Finish", f.spec || "", "Architectural Surface", "—"]) {
        const td = doc.createElement("td");
        td.textContent = String(v);
        tr.append(td);
      }
      tbody.append(tr);
    }
    for (const item of specs.ffeSchedule || []) {
      const tr = doc.createElement("tr");
      for (const v of [item.code || "FF&E", item.item || "", item.material || "", item.approxDimensions || ""]) {
        const td = doc.createElement("td");
        td.textContent = String(v);
        tr.append(td);
      }
      tbody.append(tr);
    }
    tbl.append(tbody);
    sched.append(tbl);
    sheet.append(sched);
  }

  const tb = doc.createElement("div");
  tb.className = "titleblock";
  const cells = [
    `PROJECT: Space Makeover Visualizer — ${specs?.roomType || "Interior Redesign"}`,
    `DRAWING: ${studioDrawing.label}`,
    `SCALE REF: Ceiling ${Number(studioScaleMeters).toFixed(2)}m (${(studioScaleMeters * 3.281).toFixed(1)} ft)`,
    `DATE: ${new Date().toISOString().slice(0, 10)}`,
  ];
  for (const txt of cells) {
    const div = doc.createElement("div");
    div.textContent = txt;
    tb.append(div);
  }
  sheet.append(tb);

  doc.body.append(bar, sheet);
  win.opener = null;
  trackEvent("studio_drawing_exported", { format: "print_sheet", kind: studioDrawing.kind });
}

// --- Pass 12: Scene Layer Decomposition (3-6 Registered RGBA PNG Layers) ---

export async function runLayerDecomposition({ source = "ui" } = {}) {
  const { activeImage, studioBusy, editingInFlight, thinkingLevel } = getState();
  if (studioBusy || editingInFlight) return false;
  if (!activeImage) {
    setState({ error: "Add a room photo first to decompose layers." });
    return false;
  }

  const jobGen = ++studioJobGen;
  setState({
    studioBusy: true,
    studioTab: "layers",
    inspectorTab: "layers",
    layerPromptDismissed: true,
    studioStatus: "Decomposing room into registered RGBA layers (this can take 30–90s)…",
    agentActivity: {
      action: "layers",
      label: "Splitting room into 4 RGBA layers…",
      source,
      ts: Date.now(),
    },
    error: null,
  });
  try {
    const layers = await decomposeRoomLayers(activeImage, { thinkingLevel });
    if (jobGen !== studioJobGen || getState().activeImage !== activeImage) return false;
    const alignedCount = layers.filter((l) => l.alignment?.applied).length;
    setState({
      studioLayers: layers,
      canvasViewMode: "layers",
      comparing: false,
      studioStatus: alignedCount
        ? `Split into ${layers.length} pixel-aligned RGBA layers (auto-registered ${alignedCount} drifted layer${alignedCount > 1 ? "s" : ""}) — toggle, solo, inspect in 3D stack, or export.`
        : `Split into ${layers.length} full-canvas RGBA layers — toggle, solo, inspect in 3D stack, or export.`,
    });
    trackEvent("studio_layers_decomposed", { layer_count: layers.length });
    return true;
  } catch (err) {
    if (jobGen !== studioJobGen) return false;
    logError("studio.layers", err, { source });
    setState({ error: `Layer split failed: ${formatUserError(err)}`, studioStatus: "" });
    return false;
  } finally {
    if (jobGen === studioJobGen) setState({ studioBusy: false, agentActivity: null });
  }
}

export function toggleLayerVisibility(index) {
  const layers = getState().studioLayers.map((l) =>
    l.index === index ? { ...l, visible: !l.visible } : l
  );
  setState({ studioLayers: layers });
}

// Solo a single layer (or restore all layers if that layer is already the only visible one).
export function soloLayer(index) {
  const cur = getState().studioLayers;
  const visibleCount = cur.filter((l) => l.visible).length;
  const alreadySolo = visibleCount === 1 && cur.find((l) => l.index === index)?.visible;
  const layers = cur.map((l) => ({
    ...l,
    visible: alreadySolo ? true : l.index === index,
  }));
  setState({ studioLayers: layers });
}

export function downloadLayerPng(index) {
  const layer = getState().studioLayers.find((l) => l.index === index);
  if (!layer?.blob) return;
  const slug = layer.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  triggerDownload(layer.blob, `layer-${index}-${slug}.png`);
}

// Export all RGBA layers individually plus a JSON layer-stack manifest (Photoshop / Figma / Blender).
export function exportLayeredPack() {
  const layers = getState().studioLayers;
  if (!layers.length) {
    setState({ error: "Split the room into layers first before exporting a layered pack." });
    return;
  }
  const manifest = {
    generator: "Space Makeover Visualizer (Gemini Nano Banana 3)",
    createdAt: new Date().toISOString(),
    zOrder: "bottom-to-top",
    layers: layers.map((l) => {
      const slug = l.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      return {
        index: l.index,
        name: l.label,
        filename: `layer-${l.index}-${slug}.png`,
        visible: l.visible,
        blendMode: "normal",
        alpha: l.index === 0 ? "opaque-shell" : "transparent-rgba",
      };
    }),
  };
  const files = [
    [new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }), "layers-manifest.json"],
    ...layers.map((l) => {
      const slug = l.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      return [l.blob, `layer-${l.index}-${slug}.png`];
    }),
  ];
  files.forEach(([blob, name], idx) => {
    setTimeout(() => triggerDownload(blob, name), idx * 220);
  });
  trackEvent("studio_layers_exported", { format: "layered_pack", count: layers.length });
}

export async function downloadCompositedLayers() {
  const visible = getState().studioLayers.filter((l) => l.visible && l.blob);
  if (!visible.length) {
    setState({ error: "Enable at least one layer to export a composite." });
    return;
  }
  let bitmaps = [];
  try {
    bitmaps = await Promise.all(visible.map((l) => createImageBitmap(l.blob)));
    const w = bitmaps[0].width;
    const h = bitmaps[0].height;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    for (const bmp of bitmaps) ctx.drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (blob) triggerDownload(blob, `room-layers-composite-${Date.now()}.png`);
  } catch (err) {
    logError("studio.compositeDownload", err);
    setState({ error: `Composite export failed: ${formatUserError(err)}` });
  } finally {
    for (const bmp of bitmaps) bmp.close();
  }
}

// --- Pass 13: Promptable Dense 3D Perception (Metric Depth + 3D Normals) & Blender/CAD Export ---

export async function run3dPerception(glassMode = "first-surface", { source = "ui" } = {}) {
  const { activeImage, studioBusy, editingInFlight, thinkingLevel } = getState();
  if (studioBusy || editingInFlight) return false;
  if (!activeImage) {
    setState({ error: "Add a room photo first to generate 3D geometry maps." });
    return false;
  }

  const jobGen = ++studioJobGen;
  setState({
    studioBusy: true,
    studioTab: "3d",
    inspectorTab: "studio",
    studioStatus: "Generating pixel-aligned Metric Depth + Camera-Space 3D Surface Normals…",
    agentActivity: {
      action: "3d",
      label: "Computing 3D Metric Depth & Normals…",
      source,
      ts: Date.now(),
    },
    error: null,
  });
  try {
    const level = thinkingLevel === "minimal" ? "medium" : thinkingLevel;
    const [depthBlob, normalsBlob] = await Promise.all([
      generatePerceptionMap(activeImage, "depth", { glassMode, thinkingLevel: level, imageSize: "2K" }),
      generatePerceptionMap(activeImage, "normals", { glassMode, thinkingLevel: level, imageSize: "2K" }),
    ]);
    if (jobGen !== studioJobGen || getState().activeImage !== activeImage) return false;
    setState({
      studio3d: { depthBlob, normalsBlob, albedoBlob: activeImage, glassMode, ts: Date.now() },
      studioStatus: "3D G-buffer ready — inspect in 3D or export OBJ / GLB / PLY / Blender script.",
    });
    trackEvent("studio_3d_generated", { glass_mode: glassMode });
    return true;
  } catch (err) {
    if (jobGen !== studioJobGen) return false;
    logError("studio.3d", err, { glassMode });
    setState({ error: `3D perception failed: ${formatUserError(err)}`, studioStatus: "" });
    return false;
  } finally {
    if (jobGen === studioJobGen) setState({ studioBusy: false, agentActivity: null });
  }
}

async function buildRoomMeshFromState(gridWidth = 220) {
  const { studio3d, studioScaleMeters } = getState();
  if (!studio3d) throw new Error("Generate 3D Depth + Normals first.");
  const [aBmp, dBmp, nBmp] = await Promise.all([
    createImageBitmap(studio3d.albedoBlob),
    createImageBitmap(studio3d.depthBlob),
    createImageBitmap(studio3d.normalsBlob),
  ]);
  try {
    const w = Math.min(gridWidth, aBmp.width);
    const h = Math.max(80, Math.round((w * aBmp.height) / aBmp.width));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(aBmp, 0, 0, w, h);
    const albedoRgba = ctx.getImageData(0, 0, w, h).data;
    // Nearest-neighbor for rainbow depth map prevents bilinear blending across discontinuities into ~27m pink spikes.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(dBmp, 0, 0, w, h);
    const depthRgba = ctx.getImageData(0, 0, w, h).data;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(nBmp, 0, 0, w, h);
    const normalRgba = ctx.getImageData(0, 0, w, h).data;

    // Also encode an albedo PNG copy at reasonable texture size for GLB/Blender material embedding.
    const texCanvas = document.createElement("canvas");
    texCanvas.width = Math.min(1024, aBmp.width);
    texCanvas.height = Math.round((texCanvas.width * aBmp.height) / aBmp.width);
    texCanvas.getContext("2d").drawImage(aBmp, 0, 0, texCanvas.width, texCanvas.height);
    const albedoPngBlob = await new Promise((resolve) => texCanvas.toBlob(resolve, "image/png"));
    const albedoPngBytes = albedoPngBlob ? new Uint8Array(await albedoPngBlob.arrayBuffer()) : null;

    const { depthMeters, normals } = decodePerceptionBuffers(depthRgba, normalRgba, w, h);
    const scaleFactor = Math.max(0.4, Math.min(3.0, Number(studioScaleMeters) / 2.7));
    const mesh = buildDisplacedMesh({
      width: w,
      height: h,
      depthMeters,
      normals,
      albedoRgba,
      fovDeg: 60,
      scaleFactor,
    });
    return { mesh, albedoPngBlob, albedoPngBytes };
  } finally {
    aBmp.close();
    dBmp.close();
    nBmp.close();
  }
}

export async function export3dAsset(format) {
  const { studio3d, studioScaleMeters } = getState();
  if (!studio3d) {
    setState({ error: "Generate 3D Depth + Normals first." });
    return false;
  }

  try {
    if (format === "depth") {
      triggerDownload(studio3d.depthBlob, "room_depth.png");
      trackEvent("studio_3d_exported", { format });
      return true;
    }
    if (format === "normals") {
      triggerDownload(studio3d.normalsBlob, "room_normals.png");
      trackEvent("studio_3d_exported", { format });
      return true;
    }

    const { mesh, albedoPngBlob, albedoPngBytes } = await buildRoomMeshFromState(220);

    if (format === "obj") {
      const obj = meshToObj(mesh, { mtlName: "room_3d.mtl" });
      const mtl = meshToMtl({ textureName: "room_albedo.png", normalMapName: "room_normals.png" });
      triggerDownload(new Blob([obj], { type: "text/plain;charset=utf-8" }), "room_3d.obj");
      setTimeout(
        () => triggerDownload(new Blob([mtl], { type: "text/plain;charset=utf-8" }), "room_3d.mtl"),
        180
      );
    } else if (format === "glb") {
      const glb = meshToGlb(mesh, albedoPngBytes);
      triggerDownload(new Blob([glb], { type: "model/gltf-binary" }), "room_3d.glb");
    } else if (format === "ply") {
      const ply = meshToPly(mesh);
      triggerDownload(new Blob([ply], { type: "text/plain;charset=utf-8" }), "room_3d.ply");
    } else if (format === "blender-script") {
      const py = generateBlenderScript({ ceilingHeightMeters: studioScaleMeters });
      triggerDownload(new Blob([py], { type: "text/x-python;charset=utf-8" }), "build_room_in_blender.py");
    } else if (format === "blender-kit") {
      // Download the complete self-contained Blender -> Revit/AutoCAD asset folder files.
      const py = generateBlenderScript({ ceilingHeightMeters: studioScaleMeters });
      const obj = meshToObj(mesh, { mtlName: "room_3d.mtl" });
      const mtl = meshToMtl({ textureName: "room_albedo.png", normalMapName: "room_normals.png" });
      const files = [
        [new Blob([py], { type: "text/x-python;charset=utf-8" }), "build_room_in_blender.py"],
        [new Blob([obj], { type: "text/plain;charset=utf-8" }), "room_3d.obj"],
        [new Blob([mtl], { type: "text/plain;charset=utf-8" }), "room_3d.mtl"],
        [albedoPngBlob || studio3d.albedoBlob, "room_albedo.png"],
        [studio3d.depthBlob, "room_depth.png"],
        [studio3d.normalsBlob, "room_normals.png"],
      ];
      files.forEach(([blob, name], idx) => {
        setTimeout(() => triggerDownload(blob, name), idx * 220);
      });
    }

    trackEvent("studio_3d_exported", { format });
    return true;
  } catch (err) {
    logError("studio.export3d", err, { format });
    setState({ error: `3D export failed: ${formatUserError(err)}` });
    return false;
  }
}
