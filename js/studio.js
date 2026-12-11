// studio.js — Wire the Architectural & 3D Studio modal dialog (Passes 12 & 13).
//
// Follows modern-web-guidance `dialog` & `tabs`:
//  - Native <dialog closedby="any"> opened via showModal(), with Safari pointerdown/pointerup
//    light-dismiss fallback and dialog.returnValue reset on close.
//  - Accessible single-row tablist (`role="tablist"`, `focusgroup="tablist nomemory"`, arrow-key
//    fallback for browsers without focusgroup, `aria-selected`, `hidden="until-found"` panels
//    with `beforematch` sync).
//  - Strict Blob-URL lifecycle tracking for drawing & layer previews.

import { getState, subscribe } from "./state.js";
import {
  setStudioTab,
  setStudioScaleMeters,
  runArchitecturalDrawing,
  downloadDrawingSvg,
  downloadDrawingDxf,
  downloadDrawingPng,
  printArchitecturalSheet,
  runLayerDecomposition,
  toggleLayerVisibility,
  downloadLayerPng,
  downloadCompositedLayers,
  run3dPerception,
  export3dAsset,
} from "./actions/studio.js";

const dialog = document.getElementById("studio-dialog");
const openButton = document.getElementById("studio-button");
const closeButton = document.getElementById("studio-close");
const statusEl = document.getElementById("studio-status");
const scaleInput = document.getElementById("studio-scale");
const scaleReadout = document.getElementById("studio-scale-ft");

// Tabs
const tablist = document.getElementById("studio-tablist");
const tabs = [...tablist.querySelectorAll('[role="tab"]')];
const panels = [...dialog.querySelectorAll('[role="tabpanel"]')];

// Drawings tab elements
const drawingKindSelect = document.getElementById("drawing-kind");
const generateDrawingBtn = document.getElementById("generate-drawing-btn");
const drawingPreviewWrap = document.getElementById("drawing-preview-wrap");
const drawingPreviewFrame = document.getElementById("drawing-preview-frame");
const drawingSpecsEl = document.getElementById("drawing-specs");
const dxfUnitsSelect = document.getElementById("dxf-units");
const dlSvgBtn = document.getElementById("dl-svg-btn");
const dlDxfBtn = document.getElementById("dl-dxf-btn");
const dlDrawingPngBtn = document.getElementById("dl-drawing-png-btn");
const printSheetBtn = document.getElementById("print-sheet-btn");

// Layers tab elements
const decomposeBtn = document.getElementById("decompose-layers-btn");
const layersCompositeWrap = document.getElementById("layers-composite-wrap");
const layersCompositeCanvas = document.getElementById("layers-composite-canvas");
const layersListEl = document.getElementById("layers-list");
const dlCompositeBtn = document.getElementById("dl-composite-btn");

// 3D & Blender tab elements
const glassModeRadios = dialog.querySelectorAll('input[name="glass-mode"]');
const generate3dBtn = document.getElementById("generate-3d-btn");
const viewerWrap = document.getElementById("studio-3d-wrap");
const viewerEl = document.getElementById("room-3d-viewer");
const export3dBtns = [...dialog.querySelectorAll("[data-export-3d]")];

// --- Light-dismiss fallback when `closedby="any"` is unsupported (Safari) ---
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => {
    pressedOutside = outside(e);
  });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && outside(e)) dialog.close();
  });
}

dialog.addEventListener("close", () => {
  dialog.returnValue = "";
});

openButton.addEventListener("click", () => dialog.showModal());
closeButton.addEventListener("click", () => dialog.close());

// --- Accessible tabs (selection follows focus + arrow-key fallback for non-focusgroup browsers) ---
function selectTab(tabId, { focus = false } = {}) {
  setStudioTab(tabId);
  if (focus) {
    const target = tabs.find((t) => t.dataset.tab === tabId);
    target?.focus();
    target?.scrollIntoView({ block: "nearest", inline: "nearest", container: "nearest" });
  }
}

for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab.dataset.tab));
}

tablist.addEventListener("keydown", (e) => {
  const idx = tabs.indexOf(document.activeElement);
  if (idx < 0) return;
  let next = -1;
  if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
  else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = tabs.length - 1;
  if (next >= 0) {
    e.preventDefault();
    selectTab(tabs[next].dataset.tab, { focus: true });
  }
});

// Sync active tab when native find-in-page reveals a hidden="until-found" panel.
for (const panel of panels) {
  panel.addEventListener("beforematch", () => {
    const tabId = panel.dataset.panel;
    if (tabId) setStudioTab(tabId);
  });
}

// --- Scale calibration ---
scaleInput.addEventListener("change", () => setStudioScaleMeters(scaleInput.value));

// --- Drawings actions ---
generateDrawingBtn.addEventListener("click", () => runArchitecturalDrawing(drawingKindSelect.value));
dlSvgBtn.addEventListener("click", () => downloadDrawingSvg());
dlDxfBtn.addEventListener("click", () => downloadDrawingDxf(dxfUnitsSelect.value));
dlDrawingPngBtn.addEventListener("click", () => downloadDrawingPng());
printSheetBtn.addEventListener("click", () => printArchitecturalSheet());

// --- Layers actions ---
decomposeBtn.addEventListener("click", () => runLayerDecomposition());
dlCompositeBtn.addEventListener("click", () => downloadCompositedLayers());

// --- 3D & Blender actions ---
const chosenGlassMode = () => [...glassModeRadios].find((r) => r.checked)?.value || "first-surface";
generate3dBtn.addEventListener("click", () => run3dPerception(chosenGlassMode()));
for (const btn of export3dBtns) {
  btn.addEventListener("click", () => export3dAsset(btn.dataset.export3d));
}

// --- Blob URL lifecycle & memoized rendering ---
let drawingPreviewUrl = null;
let lastDrawingTs = 0;
let lastDrawingSpecsKey = "";
let lastLayerBlobs = []; // track by Blob identity (AGENTS.md Blob discipline)
let lastVisibilityKey = "";
let compositeGen = 0;
const layerThumbUrls = new Map();
const layerCheckboxes = new Map();
let last3dKey = "";

async function redrawLayerComposite(layers) {
  const gen = ++compositeGen;
  const visible = layers.filter((l) => l.visible && l.blob);
  if (!visible.length) {
    const ctx = layersCompositeCanvas.getContext("2d");
    ctx.clearRect(0, 0, layersCompositeCanvas.width, layersCompositeCanvas.height);
    return;
  }
  const bitmaps = await Promise.all(visible.map((l) => createImageBitmap(l.blob)));
  try {
    if (gen !== compositeGen) return; // superseded by newer toggle
    const w = bitmaps[0].width;
    const h = bitmaps[0].height;
    layersCompositeCanvas.width = w;
    layersCompositeCanvas.height = h;
    const ctx = layersCompositeCanvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    for (const bmp of bitmaps) ctx.drawImage(bmp, 0, 0, w, h);
  } finally {
    for (const bmp of bitmaps) bmp.close();
  }
}

function render(state) {
  const busy = state.studioBusy || state.editingInFlight;
  openButton.disabled = state.editingInFlight || state.exportBusy;

  // Scale calibration sync
  if (document.activeElement !== scaleInput) scaleInput.value = String(state.studioScaleMeters);
  scaleReadout.textContent = `${(state.studioScaleMeters * 3.28084).toFixed(1)} ft`;

  // Status banner
  statusEl.hidden = !state.studioStatus;
  statusEl.textContent = state.studioStatus;

  // Tabs & panels
  for (const tab of tabs) {
    const active = tab.dataset.tab === state.studioTab;
    tab.setAttribute("aria-selected", String(active));
    tab.toggleAttribute("focusgroupstart", active);
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of panels) {
    const active = panel.dataset.panel === state.studioTab;
    if (active) {
      panel.removeAttribute("hidden");
    } else {
      panel.setAttribute("hidden", "until-found");
    }
  }

  // Drawings tab
  generateDrawingBtn.disabled = busy;
  generateDrawingBtn.textContent = state.studioBusy && state.studioTab === "drawings" ? "Generating…" : "Generate Drawing";
  const drw = state.studioDrawing;
  drawingPreviewWrap.hidden = !drw;
  dlSvgBtn.disabled = !drw?.svgText || busy;
  dlDxfBtn.disabled = !drw?.svgText || busy;
  dlDrawingPngBtn.disabled = !drw?.pngBlob || busy;
  printSheetBtn.disabled = !drw || busy;

  if (drw && drw.ts !== lastDrawingTs) {
    lastDrawingTs = drw.ts;
    if (drawingPreviewUrl) URL.revokeObjectURL(drawingPreviewUrl);
    const previewBlob = drw.svgText
      ? new Blob([drw.svgText], { type: "image/svg+xml" })
      : drw.pngBlob;
    drawingPreviewUrl = previewBlob ? URL.createObjectURL(previewBlob) : null;
    drawingPreviewFrame.replaceChildren();
    if (drawingPreviewUrl) {
      const previewImg = document.createElement("img");
      previewImg.id = "drawing-preview-img";
      previewImg.src = drawingPreviewUrl;
      previewImg.alt = drw.label;
      drawingPreviewFrame.append(previewImg);
    }
  } else if (!drw && drawingPreviewUrl) {
    URL.revokeObjectURL(drawingPreviewUrl);
    drawingPreviewUrl = null;
    lastDrawingTs = 0;
    lastDrawingSpecsKey = "";
    drawingPreviewFrame.replaceChildren();
    drawingSpecsEl.replaceChildren();
  }

  // Refresh architectural dimension readout whenever either the drawing OR ceiling calibration changes.
  const specsKey = drw ? `${drw.ts}:${state.studioScaleMeters}` : "";
  if (drw && specsKey !== lastDrawingSpecsKey) {
    lastDrawingSpecsKey = specsKey;
    drawingSpecsEl.replaceChildren();
    if (drw.specs) {
      const s = drw.specs;
      const summary = document.createElement("p");
      summary.className = "studio-spec-summary";
      const dims =
        s.estimatedWidthMeters && s.estimatedDepthMeters
          ? `Est. ${Number(s.estimatedWidthMeters).toFixed(1)}m × ${Number(s.estimatedDepthMeters).toFixed(1)}m · Ceiling ${Number(state.studioScaleMeters).toFixed(2)}m`
          : `Ceiling ref ${Number(state.studioScaleMeters).toFixed(2)}m`;
      summary.textContent = `${s.roomType || "Room"} (${dims})${s.styleSummary ? ` — ${s.styleSummary}` : ""}`;
      drawingSpecsEl.append(summary);
    }
  }

  // Layers tab — rebuild rows ONLY when layer Blob identities change (preserves checkbox focus & URLs on toggle!).
  decomposeBtn.disabled = busy;
  decomposeBtn.textContent = state.studioBusy && state.studioTab === "layers" ? "Splitting Layers…" : "Split Room into 4 RGBA Layers";
  const layers = state.studioLayers || [];
  layersCompositeWrap.hidden = layers.length === 0;
  dlCompositeBtn.disabled = layers.length === 0 || busy;

  const blobsChanged =
    layers.length !== lastLayerBlobs.length ||
    layers.some((l, i) => l.blob !== lastLayerBlobs[i]);
  if (blobsChanged) {
    lastLayerBlobs = layers.map((l) => l.blob);
    for (const url of layerThumbUrls.values()) URL.revokeObjectURL(url);
    layerThumbUrls.clear();
    layerCheckboxes.clear();
    layersListEl.replaceChildren();

    for (const layer of layers) {
      const row = document.createElement("div");
      row.className = "layer-row";

      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.checked = layer.visible;
      toggle.setAttribute("aria-label", `Toggle ${layer.label}`);
      toggle.addEventListener("change", () => toggleLayerVisibility(layer.index));
      layerCheckboxes.set(layer.index, toggle);

      const thumb = document.createElement("img");
      thumb.className = "layer-thumb";
      const url = URL.createObjectURL(layer.blob);
      layerThumbUrls.set(layer.index, url);
      thumb.src = url;
      thumb.alt = layer.label;

      const label = document.createElement("span");
      label.className = "layer-label";
      label.textContent = `${layer.index}. ${layer.label}`;

      const dl = document.createElement("button");
      dl.type = "button";
      dl.className = "btn-secondary layer-dl";
      dl.textContent = "PNG";
      dl.addEventListener("click", () => downloadLayerPng(layer.index));

      row.append(toggle, thumb, label, dl);
      layersListEl.append(row);
    }
  }

  const visKey = layers.map((l) => `${l.index}:${l.visible}`).join("|");
  if (blobsChanged || visKey !== lastVisibilityKey) {
    lastVisibilityKey = visKey;
    for (const layer of layers) {
      const cb = layerCheckboxes.get(layer.index);
      if (cb && cb.checked !== layer.visible) cb.checked = layer.visible;
    }
    if (layers.length) {
      redrawLayerComposite(layers).catch((err) => console.warn("[studio] composite redraw failed:", err));
    }
  }

  // 3D & Blender tab
  generate3dBtn.disabled = busy;
  generate3dBtn.textContent = state.studioBusy && state.studioTab === "3d" ? "Generating Depth & Normals…" : "Generate 3D Depth + Normals";
  const s3d = state.studio3d;
  viewerWrap.hidden = !s3d;
  for (const btn of export3dBtns) btn.disabled = !s3d || busy;

  const k3d = s3d ? `${s3d.ts}:${state.studioScaleMeters}` : "";
  if (s3d && k3d !== last3dKey) {
    last3dKey = k3d;
    viewerEl.setData({
      albedoBlob: s3d.albedoBlob,
      depthBlob: s3d.depthBlob,
      normalsBlob: s3d.normalsBlob,
      scaleMeters: state.studioScaleMeters,
    });
  } else if (!s3d) {
    last3dKey = "";
  }
}

subscribe(render);
render(getState());
