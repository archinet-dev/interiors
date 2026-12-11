// state.js — the single source of truth: a ~30-line pub/sub store.
//
// CONTRACT (from PROMPT.md "STATE & RENDER CONTRACT"):
//  - State is FLAT. No nesting beyond one level. Extend with prefixed top-level keys
//    (voiceStatus, voiceTranscript), never nested objects.
//  - getState() returns a FROZEN snapshot (mutating it throws in strict mode).
//  - setState(partial) does a SHALLOW merge of top-level keys, then notifies.
//  - subscribe(fn) returns an unsubscribe function.
//  - Notifications are BATCHED with requestAnimationFrame: many setState calls in one
//    frame coalesce into a single render.
//
// No component mutates state directly — all changes go through setState; all side effects
// live in actions/* modules.

// The canonical flat shape. Later passes extend this with more prefixed keys.
const INITIAL_STATE = {
  sourceImage: null, // Blob — the original captured/sample photo
  activeImage: null, // Blob — the current (possibly edited) image
  history: [], // [{ id, prompt, image: Blob, ts }] — edit history (Pass 3)
  historyIndex: -1, // pointer into history; activeImage mirrors history[historyIndex] (Pass 3)
  voiceStatus: "idle", // 'idle' | 'listening' | 'thinking' | 'speaking' (Pass 2)
  voiceActive: false, // true while a Live voice session is open (Pass 2)
  voiceTranscript: [], // input + output captions — [{ role, text, ts }] (Pass 2)
  editingInFlight: false, // true while an image edit is running
  editingModel: "nano3", // 'nano3' (Nano Banana 3 default) | 'fast' (Nano Banana 2.1) (Pass 11)
  thinkingLevel: "medium", // 'minimal' | 'medium' | 'high' — NB3/NB2.1 reasoning depth (Pass 11)
  cutoutBusy: false, // true while extracting a transparent RGBA cutout of the selection (Pass 11)
  exportBusy: false, // true while an export render (expand/upscale) is running (Pass 7)
  studioBusy: false, // true while generating drawings, layers, or 3D perception maps (Pass 12/13)
  studioStatus: "", // human-readable status inside Studio dialog (Pass 12/13)
  studioTab: "drawings", // 'drawings' | 'layers' | '3d' (Pass 12/13)
  studioScaleMeters: 2.7, // architectural calibration: ceiling height in meters (~9 ft) (Pass 12/13)
  studioDrawing: null, // { kind, label, svgText, pngBlob, specs, ts } (Pass 12)
  studioLayers: [], // [{ index, label, blob, visible }] — NB3 decomposed RGBA layers (Pass 12)
  studio3d: null, // { depthBlob, normalsBlob, albedoBlob, glassMode, ts } (Pass 13)
  layerPromptDismissed: false, // true when user dismissed the desktop "Layer this room?" prompt (Pass 14)
  canvasViewMode: "photo", // 'photo' | 'layers' | 'exploded' — hero stage view mode (Pass 14)
  inspectorTab: "design", // 'design' | 'layers' | 'studio' — docked desktop inspector tab (Pass 14)
  agentActivity: null, // { action, label, source, ts } | null — live UI choreography telemetry (Pass 14)
  selection: null, // { label, box:[ymin,xmin,ymax,xmax], polygon:[[y,x],...]|null, status:'locating'|'active' } (Pass 8)
  groundedEdits: true, // ground edits in Google Web+Image Search — "real products" (Pass 9/11)
  scanActive: false, // true while the walk-around camera burst streams to the voice agent (Pass 10)
  draftPreview: null, // Blob — fast Lite draft shown while the full targeted render finishes (Pass 9)
  referenceImages: [], // [{ id, image: Blob, ts }] — up to 14 item/material photos (Pass 6/11)
  comparing: false, // true while the before/after view is shown (Pass 4)
  error: null, // string | null — last user-visible error
};

let state = Object.freeze({ ...INITIAL_STATE });
const subscribers = new Set();
let pendingFrame = 0;

// Return the current frozen snapshot. Callers must not mutate it.
export function getState() {
  return state;
}

// Shallow-merge top-level keys, refreeze, then schedule a batched notify.
export function setState(partial) {
  state = Object.freeze({ ...state, ...partial });
  scheduleNotify();
}

// Subscribe to state changes; returns an unsubscribe function.
export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

// Coalesce multiple setState calls within the same animation frame into one render pass.
function scheduleNotify() {
  if (pendingFrame) return;
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    const snapshot = state;
    for (const fn of subscribers) fn(snapshot);
  });
}
