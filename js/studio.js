// studio.js — Wire the Architectural & 3D Studio modal dialog AND Docked Desktop Inspector (Passes 12–14).

import { getState, subscribe } from "./state.js";
import { logError } from "./logger.js";
import {
  setStudioTab,
  setStudioScaleMeters,
  setCanvasViewMode,
  runArchitecturalDrawing,
  downloadDrawingSvg,
  downloadDrawingDxf,
  downloadDrawingPng,
  printArchitecturalSheet,
  runLayerDecomposition,
  toggleLayerVisibility,
  soloLayer,
  downloadLayerPng,
  downloadCompositedLayers,
  exportLayeredPack,
  run3dPerception,
  export3dAsset,
} from "./actions/studio.js";

const dialog = document.getElementById("studio-dialog");
const openButton = document.getElementById("studio-button");
const closeButton = document.getElementById("studio-close");
const statusEl = document.getElementById("studio-status");
const scaleInput = document.getElementById("studio-scale");
const scaleReadout = document.getElementById("studio-scale-ft");

// Studio modal tabs
const tablist = document.getElementById("studio-tablist");
const tabs = [...tablist.querySelectorAll('[role="tab"]')];
const panels = [...dialog.querySelectorAll('[role="tabpanel"]')];

// Studio modal Drawings tab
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

// Studio modal Layers tab
const decomposeBtn = document.getElementById("decompose-layers-btn");
const layersCompositeWrap = document.getElementById("layers-composite-wrap");
const layersCompositeCanvas = document.getElementById("layers-composite-canvas");
const layersListEl = document.getElementById("layers-list");
const dlCompositeBtn = document.getElementById("dl-composite-btn");
const dlLayeredPackBtn = document.getElementById("dl-layered-pack-btn");

// Studio modal 3D & Blender tab
const glassModeRadios = dialog.querySelectorAll('input[name="glass-mode"]');
const generate3dBtn = document.getElementById("generate-3d-btn");
const viewerWrap = document.getElementById("studio-3d-wrap");
const viewerEl = document.getElementById("room-3d-viewer");
const export3dBtns = [...dialog.querySelectorAll("[data-export-3d]")];

// Docked Desktop Inspector elements (Pass 14)
const dockLayersEmpty = document.getElementById("dock-layers-empty");
const dockLayersActive = document.getElementById("dock-layers-active");
const dockSplitBtn = document.getElementById("dock-split-btn");
const dockResplitBtn = document.getElementById("dock-resplit-btn");
const dockModeLayers = document.getElementById("dock-mode-layers");
const dockModeExploded = document.getElementById("dock-mode-exploded");
const dockLayersList = document.getElementById("dock-layers-list");
const dockExportPack = document.getElementById("dock-export-pack");
const dockExportComposite = document.getElementById("dock-export-composite");
const quickDrawingBtns = [...document.querySelectorAll("[data-quick-drawing]")];
const dockDrawingReady = document.getElementById("dock-drawing-ready");
const dockDrawingLabel = document.getElementById("dock-drawing-label");
const dockDlDxf = document.getElementById("dock-dl-dxf");
const dockDlSvg = document.getElementById("dock-dl-svg");
const dockOpenDrawings = document.getElementById("dock-open-drawings");
const dockGen3d = document.getElementById("dock-gen-3d");
const dockOpen3d = document.getElementById("dock-open-3d");
const dock3dReady = document.getElementById("dock-3d-ready");
const dockDlBlender = document.getElementById("dock-dl-blender");
const dockDlGlb = document.getElementById("dock-dl-glb");
const dockAgentCards = [...document.querySelectorAll("[data-agent-target]")];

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

function openStudioOn(tabId) {
  if (tabId) setStudioTab(tabId);
  if (!dialog.open) dialog.showModal();
}

openButton.addEventListener("click", () => openStudioOn());
closeButton.addEventListener("click", () => dialog.close());

// --- Accessible tabs ---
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

for (const panel of panels) {
  panel.addEventListener("beforematch", () => {
    if (panel.dataset.panel) setStudioTab(panel.dataset.panel);
  });
}

scaleInput.addEventListener("change", () => setStudioScaleMeters(scaleInput.value));

// Modal actions
generateDrawingBtn.addEventListener("click", () => runArchitecturalDrawing(drawingKindSelect.value));
dlSvgBtn.addEventListener("click", () => downloadDrawingSvg());
dlDxfBtn.addEventListener("click", () => downloadDrawingDxf(dxfUnitsSelect.value));
dlDrawingPngBtn.addEventListener("click", () => downloadDrawingPng());
printSheetBtn.addEventListener("click", () => printArchitecturalSheet());

decomposeBtn.addEventListener("click", () => runLayerDecomposition());
dlCompositeBtn.addEventListener("click", () => downloadCompositedLayers());
dlLayeredPackBtn.addEventListener("click", () => exportLayeredPack());

const chosenGlassMode = () => [...glassModeRadios].find((r) => r.checked)?.value || "first-surface";
generate3dBtn.addEventListener("click", () => run3dPerception(chosenGlassMode()));
for (const btn of export3dBtns) {
  btn.addEventListener("click", () => export3dAsset(btn.dataset.export3d));
}

// Docked Inspector actions (Pass 14)
dockSplitBtn.addEventListener("click", () => runLayerDecomposition());
dockResplitBtn.addEventListener("click", () => runLayerDecomposition());
dockModeLayers.addEventListener("click", () => setCanvasViewMode("layers"));
dockModeExploded.addEventListener("click", () => setCanvasViewMode("exploded"));
dockExportPack.addEventListener("click", () => exportLayeredPack());
dockExportComposite.addEventListener("click", () => downloadCompositedLayers());

for (const btn of quickDrawingBtns) {
  btn.addEventListener("click", () => {
    drawingKindSelect.value = btn.dataset.quickDrawing;
    openStudioOn("drawings");
    runArchitecturalDrawing(btn.dataset.quickDrawing);
  });
}
dockDlDxf.addEventListener("click", () => downloadDrawingDxf(dxfUnitsSelect.value));
dockDlSvg.addEventListener("click", () => downloadDrawingSvg());
dockOpenDrawings.addEventListener("click", () => openStudioOn("drawings"));

dockGen3d.addEventListener("click", () => {
  openStudioOn("3d");
  run3dPerception(chosenGlassMode());
});
dockOpen3d.addEventListener("click", () => openStudioOn("3d"));
dockDlBlender.addEventListener("click", () => export3dAsset("blender-kit"));
dockDlGlb.addEventListener("click", () => export3dAsset("glb"));

// --- Blob URL lifecycle & memoized rendering ---
let drawingPreviewUrl = null;
let lastDrawingTs = 0;
let lastDrawingSpecsKey = "";
let lastLayerBlobs = [];
let lastVisibilityKey = "";
let compositeGen = 0;
const layerThumbUrls = new Map();
const modalCheckboxes = new Map();
const dockCheckboxes = new Map();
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
    if (gen !== compositeGen) return;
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

function buildLayerRow(layer, url, checkboxMap) {
  const row = document.createElement("div");
  row.className = "layer-row";

  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.checked = layer.visible;
  toggle.setAttribute("aria-label", `Toggle ${layer.label}`);
  toggle.addEventListener("change", () => toggleLayerVisibility(layer.index));
  checkboxMap.set(layer.index, toggle);

  const thumb = document.createElement("img");
  thumb.className = "layer-thumb";
  thumb.src = url;
  thumb.alt = layer.label;

  const label = document.createElement("span");
  label.className = "layer-label";
  label.textContent = `${layer.index}. ${layer.label}`;
  label.title = layer.label;

  const soloBtn = document.createElement("button");
  soloBtn.type = "button";
  soloBtn.className = "btn-secondary layer-btn";
  soloBtn.textContent = "Solo";
  soloBtn.addEventListener("click", () => soloLayer(layer.index));

  const dl = document.createElement("button");
  dl.type = "button";
  dl.className = "btn-secondary layer-btn";
  dl.textContent = "PNG";
  dl.addEventListener("click", () => downloadLayerPng(layer.index));

  row.append(toggle, thumb, label, soloBtn, dl);
  return row;
}

function render(state) {
  const busy = state.studioBusy || state.editingInFlight;
  openButton.disabled = state.editingInFlight || state.exportBusy;

  if (document.activeElement !== scaleInput) scaleInput.value = String(state.studioScaleMeters);
  scaleReadout.textContent = `${(state.studioScaleMeters * 3.28084).toFixed(1)} ft`;

  statusEl.hidden = !state.studioStatus;
  statusEl.textContent = state.studioStatus;

  // Agent choreography focus highlight on docked CAD/3D cards
  for (const card of dockAgentCards) {
    card.dataset.agentFocus = String(state.agentActivity?.action === card.dataset.agentTarget);
  }

  for (const tab of tabs) {
    const active = tab.dataset.tab === state.studioTab;
    tab.setAttribute("aria-selected", String(active));
    tab.toggleAttribute("focusgroupstart", active);
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of panels) {
    const active = panel.dataset.panel === state.studioTab;
    if (active) panel.removeAttribute("hidden");
    else panel.setAttribute("hidden", "until-found");
  }

  // Drawings tab + Dock quick-bar
  generateDrawingBtn.disabled = busy;
  generateDrawingBtn.textContent = state.studioBusy && state.studioTab === "drawings" ? "Generating…" : "Generate Drawing";
  for (const btn of quickDrawingBtns) btn.disabled = busy;

  const drw = state.studioDrawing;
  drawingPreviewWrap.hidden = !drw;
  dockDrawingReady.hidden = !drw;
  if (drw) dockDrawingLabel.textContent = `${drw.label} ready`;
  dlSvgBtn.disabled = !drw?.svgText || busy;
  dlDxfBtn.disabled = !drw?.svgText || busy;
  dlDrawingPngBtn.disabled = !drw?.pngBlob || busy;
  printSheetBtn.disabled = !drw || busy;
  dockDlDxf.disabled = !drw?.svgText || busy;
  dockDlSvg.disabled = !drw?.svgText || busy;
  dockOpenDrawings.disabled = busy;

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

  // Layers tab (both Modal AND Docked Desktop Inspector — rebuild ONLY when Blob identities change)
  const layers = state.studioLayers || [];
  decomposeBtn.disabled = busy;
  decomposeBtn.textContent = state.studioBusy && state.studioTab === "layers" ? "Splitting Layers…" : "Split Room into 4 RGBA Layers";
  dockSplitBtn.disabled = busy;
  dockSplitBtn.textContent = state.studioBusy && state.studioTab === "layers" ? "Splitting Layers…" : "Split Room into 4 RGBA Layers";
  dockResplitBtn.disabled = busy;

  layersCompositeWrap.hidden = layers.length === 0;
  dlCompositeBtn.disabled = layers.length === 0 || busy;
  dlLayeredPackBtn.disabled = layers.length === 0 || busy;
  dockExportPack.disabled = layers.length === 0 || busy;
  dockExportComposite.disabled = layers.length === 0 || busy;

  dockLayersEmpty.hidden = layers.length > 0;
  dockLayersActive.hidden = layers.length === 0;
  dockModeLayers.setAttribute("aria-pressed", String(state.canvasViewMode === "layers"));
  dockModeExploded.setAttribute("aria-pressed", String(state.canvasViewMode === "exploded"));

  const blobsChanged =
    layers.length !== lastLayerBlobs.length ||
    layers.some((l, i) => l.blob !== lastLayerBlobs[i]);
  if (blobsChanged) {
    lastLayerBlobs = layers.map((l) => l.blob);
    for (const url of layerThumbUrls.values()) URL.revokeObjectURL(url);
    layerThumbUrls.clear();
    modalCheckboxes.clear();
    dockCheckboxes.clear();
    layersListEl.replaceChildren();
    dockLayersList.replaceChildren();

    for (const layer of layers) {
      const url = URL.createObjectURL(layer.blob);
      layerThumbUrls.set(layer.index, url);
      layersListEl.append(buildLayerRow(layer, url, modalCheckboxes));
      dockLayersList.append(buildLayerRow(layer, url, dockCheckboxes));
    }
  }

  const visKey = layers.map((l) => `${l.index}:${l.visible}`).join("|");
  if (blobsChanged || visKey !== lastVisibilityKey) {
    lastVisibilityKey = visKey;
    for (const layer of layers) {
      const mcb = modalCheckboxes.get(layer.index);
      if (mcb && mcb.checked !== layer.visible) mcb.checked = layer.visible;
      const dcb = dockCheckboxes.get(layer.index);
      if (dcb && dcb.checked !== layer.visible) dcb.checked = layer.visible;
    }
    if (layers.length) {
      redrawLayerComposite(layers).catch((err) => logError("studio.compositeRedraw", err));
    } else {
      layersCompositeCanvas.width = 0;
      layersCompositeCanvas.height = 0;
    }
  }

  // 3D & Blender tab + Dock quick-bar
  generate3dBtn.disabled = busy;
  generate3dBtn.textContent = state.studioBusy && state.studioTab === "3d" ? "Generating Depth & Normals…" : "Generate 3D Depth + Normals";
  dockGen3d.disabled = busy;
  const s3d = state.studio3d;
  viewerWrap.hidden = !s3d;
  dock3dReady.hidden = !s3d;
  for (const btn of export3dBtns) btn.disabled = !s3d || busy;
  dockDlBlender.disabled = !s3d || busy;
  dockDlGlb.disabled = !s3d || busy;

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
