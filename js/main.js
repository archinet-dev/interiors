// main.js — wires the UI to state and actions, and renders.
//
// Pass 14: Adds responsive Architectural Workbench orchestration — header telemetry pill,
// live AI scan beam + Agent Action HUD, on-canvas RGBA layer composite & 3D exploded layer stack,
// desktop layering prompt, and docked Inspector tab navigation with View Transitions.

import "./components/camera-capture.js";
import "./components/voice-indicator.js";
import "./components/edit-history.js";
import "./components/before-after.js";
import "./components/reference-tray.js";
import "./components/room-3d-viewer.js";
import "./settings.js";
import "./export.js";
import "./studio.js";
import "./selectionOverlay.js";
import "./realMatches.js";
import "./theme.js";
import "./toast.js";
import "./pwa.js";

import { getState, setState, subscribe } from "./state.js";
import { installGlobalErrorHandlers, logError, logWarn } from "./logger.js";
import { runEdit } from "./actions/editImage.js";
import { setPhoto } from "./actions/setPhoto.js";
import { stopVoiceSession } from "./actions/voiceSession.js";
import { undo, redo, clearHistory, applyRestoredSession } from "./actions/history.js";
import { clearReferences } from "./actions/references.js";
import { clearSelection, cutoutSelection } from "./actions/select.js";
import {
  clearStudioOutputs,
  dismissLayerPrompt,
  runLayerDecomposition,
  setCanvasViewMode,
  setInspectorTab,
  soloLayer,
} from "./actions/studio.js";
import { shareImage } from "./actions/exportImage.js";
import { loadSession } from "./db/idb.js";
import { attachZoomPan } from "./zoomPan.js";

const SAMPLE_PROMPT =
  "Add a large leafy potted houseplant in the empty corner of the room, matching the existing lighting and perspective.";

const SUGGESTIONS = [
  { label: "Add plants", prompt: "Add a few large potted plants to bring greenery into the room, matching the existing lighting and perspective." },
  { label: "Warmer walls", prompt: "Repaint the walls in a warm, inviting tone that suits the room, keeping the geometry and lighting." },
  { label: "Cozy + modern", prompt: "Restyle the room to feel cozy and modern with updated furniture and soft decor, preserving the layout and perspective." },
  { label: "Declutter", prompt: "Declutter the room — remove clutter and excess objects for a clean, tidy, well-staged look." },
];

const DIRECTIONS = [
  { title: "Warm minimal", desc: "Oak tones, fewer objects, soft light.", prompt: "Restyle this room in a warm minimal style — light oak/wood tones, fewer objects, soft natural light — keeping the existing layout and perspective." },
  { title: "Bold & green", desc: "Deep green sofa, lots of plants.", prompt: "Restyle this room boldly — a deep green sofa and lots of leafy plants — keeping the room's geometry and perspective." },
  { title: "Mid-century", desc: "Walnut, brass, warm accents.", prompt: "Restyle this room in mid-century modern style — walnut wood, brass accents, warm tones — keeping the layout and perspective." },
];

// --- DOM references ---
const capture = document.getElementById("capture");
const heroStage = document.getElementById("hero-stage");
const studioInspector = document.getElementById("studio-inspector");
const headerModelPill = document.getElementById("header-model-pill");
const topbar = document.getElementById("topbar");
const imageView = document.getElementById("image-view");
const voice = document.getElementById("voice");
const directions = document.getElementById("directions");
const dirGrid = document.getElementById("dir-grid");
const suggestions = document.getElementById("suggestions");
const references = document.getElementById("references");
const historyStrip = document.getElementById("history");
const actions = document.getElementById("actions");
const img = document.getElementById("room-image");
const compareView = document.getElementById("compare-view");
const compareButton = document.getElementById("compare-button");
const compareLabel = compareButton.querySelector(".btn-label");
const downloadButton = document.getElementById("download-button");
const shareButton = document.getElementById("share-button");
const proHint = document.getElementById("pro-hint");
const editButton = document.getElementById("edit-button");
const undoButton = document.getElementById("undo-button");
const redoButton = document.getElementById("redo-button");
const retakeButton = document.getElementById("retake-button");
const selectionBar = document.getElementById("selection-bar");
const selectionText = document.getElementById("selection-text");
const selectionActions = document.getElementById("selection-actions");
const selectionCutout = document.getElementById("selection-cutout");
const selectionPin = document.getElementById("selection-pin");
const selectionClear = document.getElementById("selection-clear");

// Pass 14 Workbench DOM references
const stageModeGroup = document.getElementById("stage-mode-group");
const stageModeBtns = [...stageModeGroup.querySelectorAll(".stage-mode-btn")];
const canvasLayersWrap = document.getElementById("canvas-layers-wrap");
const heroLayersCanvas = document.getElementById("hero-layers-canvas");
const canvasExplodedWrap = document.getElementById("canvas-exploded-wrap");
const explodedStack = document.getElementById("exploded-stack");
const scanBeam = document.getElementById("scan-beam");
const agentHud = document.getElementById("agent-hud");
const agentHudText = document.getElementById("agent-hud-text");
const layerPromptBanner = document.getElementById("layer-prompt-banner");
const lpbAccept = document.getElementById("lpb-accept");
const lpbDismiss = document.getElementById("lpb-dismiss");
const inspectorTablist = document.getElementById("inspector-tablist");
const inspectorTabs = [...inspectorTablist.querySelectorAll('[role="tab"]')];
const inspectorPanels = [...studioInspector.querySelectorAll('[role="tabpanel"]')];
const layersBadge = document.getElementById("itab-layers-badge");

const chipButtons = SUGGESTIONS.map(({ label, prompt }) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "chip";
  btn.textContent = label;
  btn.addEventListener("click", () => runEdit(prompt));
  suggestions.append(btn);
  return btn;
});

const directionCards = DIRECTIONS.map(({ title, desc, prompt }) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "direction";
  const t = document.createElement("span");
  t.className = "dir-title";
  t.textContent = title;
  const d = document.createElement("span");
  d.className = "dir-desc";
  d.textContent = desc;
  btn.append(t, d);
  btn.addEventListener("click", () => runEdit(prompt));
  dirGrid.append(btn);
  return btn;
});

const { reset: resetZoom } = attachZoomPan(imageView, document.getElementById("canvas-wrap"), img);

// --- Blob-URL lifecycle tracking ---
let renderedBlob = null;
let renderedUrl = null;
const explodedUrls = new Map();
let lastExplodedBlobs = [];
let lastHeroLayerBlobs = [];
let lastHeroLayerVis = "";
let lastHeroViewMode = "";
let heroCompositeGen = 0;

const prefersReducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const wideQuery = matchMedia("(min-width: 960px)");

const EMPTY_IMG_SRC = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/%3E";

function withViewTransition(fn) {
  if (document.startViewTransition && !prefersReducedMotion.matches) {
    const vt = document.startViewTransition(fn);
    vt.ready.catch(() => {});
    vt.finished.catch(() => {});
  } else {
    fn();
  }
}

async function redrawHeroLayerComposite(layers) {
  const gen = ++heroCompositeGen;
  const visible = layers.filter((l) => l.visible && l.blob);
  if (!visible.length) {
    const ctx = heroLayersCanvas.getContext("2d");
    ctx.clearRect(0, 0, heroLayersCanvas.width, heroLayersCanvas.height);
    return;
  }
  const bitmaps = await Promise.all(visible.map((l) => createImageBitmap(l.blob)));
  try {
    if (gen !== heroCompositeGen) return;
    const w = bitmaps[0].width;
    const h = bitmaps[0].height;
    heroLayersCanvas.width = w;
    heroLayersCanvas.height = h;
    const ctx = heroLayersCanvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    for (const bmp of bitmaps) ctx.drawImage(bmp, 0, 0, w, h);
  } finally {
    for (const bmp of bitmaps) bmp.close();
  }
}

function clearExplodedStack() {
  lastExplodedBlobs = [];
  for (const u of explodedUrls.values()) URL.revokeObjectURL(u);
  explodedUrls.clear();
  explodedStack.replaceChildren();
}

function syncExplodedStack(layers) {
  const blobsChanged =
    layers.length !== lastExplodedBlobs.length ||
    layers.some((l, i) => l.blob !== lastExplodedBlobs[i]);
  if (blobsChanged) {
    clearExplodedStack();
    lastExplodedBlobs = layers.map((l) => l.blob);

    layers.forEach((layer, idx) => {
      if (!layer.blob) return;
      const plane = document.createElement("button");
      plane.type = "button";
      plane.className = "exploded-plane";
      plane.dataset.layerIdx = String(layer.index);
      plane.style.setProperty("--layer-i", String(idx));
      plane.setAttribute("aria-label", `Solo ${layer.label}`);
      plane.title = `Click to solo: ${layer.label}`;
      plane.addEventListener("click", () => soloLayer(layer.index));

      const url = URL.createObjectURL(layer.blob);
      explodedUrls.set(layer.index, url);
      const im = document.createElement("img");
      im.src = url;
      im.alt = layer.label;

      const tag = document.createElement("span");
      tag.className = "exploded-tag";
      tag.textContent = `${layer.index} · ${layer.label.split("(")[0].trim()}`;

      plane.append(im, tag);
      explodedStack.append(plane);
    });
  }
  for (const plane of explodedStack.children) {
    const idx = Number(plane.dataset.layerIdx);
    const layer = layers.find((l) => l.index === idx);
    plane.dataset.hiddenLayer = String(!layer?.visible);
  }
}

function render(state) {
  const hasPhoto = Boolean(state.sourceImage);
  const comparing = hasPhoto && state.comparing;
  const hasLayers = state.studioLayers.length > 0;
  const viewMode = hasLayers ? state.canvasViewMode : "photo";
  const isWide = wideQuery.matches;

  capture.hidden = hasPhoto;
  heroStage.hidden = !hasPhoto;
  studioInspector.hidden = !hasPhoto;
  topbar.hidden = !hasPhoto;
  imageView.hidden = !hasPhoto || comparing;
  compareView.hidden = !comparing;
  voice.hidden = !hasPhoto;
  directions.hidden = !hasPhoto;
  suggestions.hidden = !hasPhoto;
  references.hidden = !hasPhoto;
  historyStrip.hidden = !hasPhoto;
  actions.hidden = !hasPhoto;

  // Header model telemetry pill
  headerModelPill.hidden = !hasPhoto;
  if (hasPhoto) {
    const mName = state.editingModel === "fast" ? "Nano Banana 2.1" : "Nano Banana 3";
    const tName = state.thinkingLevel[0].toUpperCase() + state.thinkingLevel.slice(1);
    headerModelPill.textContent = `${mName} · ${tName}`;
  }

  // Canvas mode segmented toggle (Photo / Layers / 3D Stack)
  if (imageView.dataset.viewMode !== viewMode && viewMode !== "photo") resetZoom();
  imageView.dataset.viewMode = viewMode;
  stageModeGroup.hidden = !hasLayers || comparing;
  for (const btn of stageModeBtns) {
    btn.setAttribute("aria-pressed", String(btn.dataset.canvasMode === viewMode));
  }
  canvasLayersWrap.hidden = viewMode !== "layers";
  canvasExplodedWrap.hidden = viewMode !== "exploded";
  img.style.visibility = viewMode === "photo" ? "visible" : "hidden";

  // Blob-identity comparison for layer redraws & eager revocation on re-split or clear (Blob discipline)
  const layerBlobsChanged =
    state.studioLayers.length !== lastHeroLayerBlobs.length ||
    state.studioLayers.some((l, i) => l.blob !== lastHeroLayerBlobs[i]);
  if (layerBlobsChanged && explodedUrls.size) {
    clearExplodedStack();
  }
  if (hasLayers && (viewMode === "layers" || viewMode === "exploded")) {
    const visKey = state.studioLayers.map((l) => `${l.index}:${l.visible}`).join("|");
    if (layerBlobsChanged || visKey !== lastHeroLayerVis || viewMode !== lastHeroViewMode) {
      lastHeroLayerBlobs = state.studioLayers.map((l) => l.blob);
      lastHeroLayerVis = visKey;
      lastHeroViewMode = viewMode;
      if (viewMode === "layers") {
        redrawHeroLayerComposite(state.studioLayers).catch((e) => logError("main.heroComposite", e));
      } else {
        syncExplodedStack(state.studioLayers);
      }
    }
  } else if (!hasLayers && (lastExplodedBlobs.length || lastHeroLayerBlobs.length || heroLayersCanvas.width)) {
    clearExplodedStack();
    lastHeroLayerBlobs = [];
    lastHeroLayerVis = "";
    lastHeroViewMode = "";
    heroLayersCanvas.width = 0;
    heroLayersCanvas.height = 0;
  }

  // Live AI scan beam & Agent Action HUD choreography
  const activeWork = Boolean(state.agentActivity || state.editingInFlight || state.studioBusy || state.cutoutBusy);
  imageView.dataset.busy = String(activeWork);
  scanBeam.hidden = !(state.editingInFlight || state.agentActivity?.action === "layers" || state.agentActivity?.action === "editing");
  const hudText =
    state.agentActivity
      ? `${state.agentActivity.source === "voice" ? "Voice Agent · " : ""}${state.agentActivity.label}`
      : state.editingInFlight ? "Redesigning room…"
      : state.cutoutBusy ? "Extracting transparent cutout…"
      : "";
  agentHud.hidden = !hudText;
  if (hudText) agentHudText.textContent = hudText;

  // Desktop "Layer this room?" prompt banner (shown on wide screens when photo loaded & not yet layered)
  layerPromptBanner.hidden = !hasPhoto || hasLayers || state.layerPromptDismissed || state.studioBusy;
  lpbAccept.disabled = activeWork;

  // Docked Inspector tabs (wide screens use tabs; narrow screens show Design flow directly)
  layersBadge.hidden = !hasLayers;
  if (hasLayers) layersBadge.textContent = String(state.studioLayers.length);
  const activeItab = isWide ? state.inspectorTab : "design";
  for (const tab of inspectorTabs) {
    const active = tab.dataset.itab === activeItab;
    tab.setAttribute("aria-selected", String(active));
    tab.toggleAttribute("focusgroupstart", active);
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of inspectorPanels) {
    const active = panel.dataset.ipanel === activeItab;
    if (active) panel.removeAttribute("hidden");
    else if (isWide) panel.setAttribute("hidden", "until-found");
    else panel.hidden = true;
  }

  // Tap-to-select bar
  selectionBar.hidden = !hasPhoto || comparing || viewMode !== "photo";
  const sel = state.selection;
  const selActive = sel?.status === "active";
  selectionBar.classList.toggle("active", selActive);
  selectionText.textContent =
    state.cutoutBusy ? `Extracting transparent cutout of ${sel?.label || "object"}…`
    : selActive ? `Selected: ${sel.label} — hard-masked edit or extract cutout`
    : sel?.status === "locating" ? "Identifying…"
    : "Tap any object in the photo to edit just that";
  selectionActions.hidden = !selActive;
  selectionCutout.disabled = state.cutoutBusy || state.editingInFlight;
  selectionPin.disabled = state.cutoutBusy || state.editingInFlight;
  selectionClear.hidden = !sel;

  // Compare toggle + Thinking/Model hint
  compareButton.setAttribute("aria-pressed", String(state.comparing));
  if (compareLabel) compareLabel.textContent = state.comparing ? "Exit compare" : "Compare";
  if (hasPhoto && state.thinkingLevel === "high") {
    proHint.hidden = false;
    proHint.textContent =
      state.editingModel === "fast"
        ? "Nano Banana 2.1 · High thinking — sharper layout reasoning, a little slower."
        : "Nano Banana 3 · High thinking — deepest spatial precision, a little slower.";
  } else if (hasPhoto && state.editingModel === "fast") {
    proHint.hidden = false;
    proHint.textContent = "Nano Banana 2.1 (Fast) selected — quicker iteration; switch to Nano Banana 3 for hard masks & 8K.";
  } else {
    proHint.hidden = true;
  }

  const busy = state.editingInFlight || state.studioBusy;
  editButton.disabled = busy;
  editButton.textContent = state.editingInFlight ? "Editing…" : "Try a sample edit";
  retakeButton.disabled = busy;
  downloadButton.disabled = busy || state.exportBusy;
  shareButton.disabled = busy || state.exportBusy;

  for (const chip of chipButtons) chip.disabled = busy;
  for (const card of directionCards) card.disabled = busy;

  undoButton.disabled = busy || state.historyIndex <= 0;
  redoButton.disabled = busy || state.historyIndex >= state.history.length - 1;

  const showingDraft = Boolean(state.editingInFlight && state.draftPreview);
  document.getElementById("draft-badge").hidden = !showingDraft;

  const displayBlob = showingDraft ? state.draftPreview : state.activeImage;
  if (displayBlob && displayBlob !== renderedBlob) {
    swapImage(displayBlob);
  } else if (!state.activeImage && renderedUrl) {
    URL.revokeObjectURL(renderedUrl);
    renderedUrl = null;
    renderedBlob = null;
    img.src = EMPTY_IMG_SRC;
  }
}

function swapImage(blob) {
  const nextUrl = URL.createObjectURL(blob);
  const prevUrl = renderedUrl;
  const apply = () => {
    img.src = nextUrl;
  };
  const finalize = () => {
    if (prevUrl) URL.revokeObjectURL(prevUrl);
  };

  renderedBlob = blob;
  renderedUrl = nextUrl;

  if (document.startViewTransition && !prefersReducedMotion.matches) {
    const vt = document.startViewTransition(apply);
    vt.ready.catch(() => {});
    vt.finished.catch(() => {}).finally(finalize);
  } else {
    apply();
    requestAnimationFrame(finalize);
  }
}

// --- Wire up ---
capture.addEventListener("photo", (e) => withViewTransition(() => setPhoto(e.detail.blob)));
editButton.addEventListener("click", () => runEdit(SAMPLE_PROMPT));
undoButton.addEventListener("click", () => undo());
redoButton.addEventListener("click", () => redo());
shareButton.addEventListener("click", () => shareImage());

selectionClear.addEventListener("click", () => clearSelection({ announce: true }));
selectionCutout.addEventListener("click", () => cutoutSelection({ addToReferences: false }));
selectionPin.addEventListener("click", () => cutoutSelection({ addToReferences: true }));

// Pass 14: Canvas mode switcher (Photo / Layers / 3D Stack)
for (const btn of stageModeBtns) {
  btn.addEventListener("click", () => withViewTransition(() => setCanvasViewMode(btn.dataset.canvasMode)));
}

// Pass 14: Desktop "Layer this room?" prompt buttons
lpbAccept.addEventListener("click", () => runLayerDecomposition());
lpbDismiss.addEventListener("click", () => dismissLayerPrompt());

// Pass 14: Docked Inspector Tabs + keyboard navigation + beforematch sync
for (const tab of inspectorTabs) {
  tab.addEventListener("click", () => setInspectorTab(tab.dataset.itab));
}
inspectorTablist.addEventListener("keydown", (e) => {
  const idx = inspectorTabs.indexOf(document.activeElement);
  if (idx < 0) return;
  let next = -1;
  if (e.key === "ArrowRight") next = (idx + 1) % inspectorTabs.length;
  else if (e.key === "ArrowLeft") next = (idx - 1 + inspectorTabs.length) % inspectorTabs.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = inspectorTabs.length - 1;
  if (next >= 0) {
    e.preventDefault();
    const target = inspectorTabs[next];
    setInspectorTab(target.dataset.itab);
    target.focus();
  }
});
for (const panel of inspectorPanels) {
  panel.addEventListener("beforematch", () => {
    if (panel.dataset.ipanel) setInspectorTab(panel.dataset.ipanel);
  });
}

compareButton.addEventListener("click", () => {
  withViewTransition(() => setState({ comparing: !getState().comparing }));
});

retakeButton.addEventListener("click", () => {
  stopVoiceSession();
  clearHistory();
  clearReferences();
  clearSelection();
  clearStudioOutputs();
  withViewTransition(() => setState({ sourceImage: null, activeImage: null, error: null, comparing: false }));
});

wideQuery.addEventListener("change", () => render(getState()));

addEventListener("keydown", (e) => {
  const target = e.composedPath?.()[0] ?? e.target;
  const tag = target?.tagName;
  if (target?.isContentEditable || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (e.key === "Escape" && getState().selection && !document.querySelector("dialog[open]")) {
    clearSelection({ announce: true });
    return;
  }

  const meta = e.metaKey || e.ctrlKey;
  if (!meta || e.key.toLowerCase() !== "z") return;
  if (!getState().sourceImage || getState().editingInFlight) return;
  e.preventDefault();
  if (e.shiftKey) redo();
  else undo();
});

installGlobalErrorHandlers(getState);
subscribe(render);

loadSession()
  .then((session) => {
    if (applyRestoredSession(session)) console.log("[main] restored session:", session.history.length, "entries");
  })
  .catch((err) => logWarn("main.restoreSession", err))
  .finally(() => render(getState()));
