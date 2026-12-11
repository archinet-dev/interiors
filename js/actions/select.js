// actions/select.js — tap-to-select an object in the room (Pass 8).
//
// The user taps the photo (or the voice agent names an object); we ask the vision model to
// locate it and store the result in state.selection. While a lookup runs, selection holds
// { status: 'locating' } so the UI can show progress; a successful lookup flips it to
// { status: 'active', label, box, polygon }. Edits read the active selection and scope
// themselves to it (see actions/editImage.js).

import { getState, setState } from "../state.js";
import { locateObject, extractObjectCutout } from "../apiClient.js";
import { addReference } from "./references.js";
import { trackEvent } from "../analytics.js";
import { logError, formatUserError } from "../logger.js";

let generation = 0; // invalidates in-flight lookups when a newer tap/clear lands

// Select whatever object is at the tapped point (y, x normalized to 0-1000). Announces the
// result to a live voice session so the agent knows what "this" now means.
export async function selectAtPoint(y, x) {
  const sel = await runLocate({ point: [Math.round(y), Math.round(x)] });
  if (sel) {
    // Dynamic import: voiceSession imports this module, so a static import would be a cycle.
    import("./voiceSession.js").then((m) => m.announceSelection(sel.label)).catch(() => {});
  }
  return sel;
}

// Select an object by natural-language description (voice path: "the grey sofa"). No announce —
// this path is driven BY the agent, which already knows the target.
export async function selectByQuery(query) {
  return runLocate({ query });
}

// EVERY clear that removed an active selection is announced to the live agent — including
// programmatic ones (edit landed, undo/redo, image swap). The agent is told selections stand
// "until cleared", so staying silent here would leave it resolving "this/it" to a stale object
// and omitting `target` while the app no longer scopes anything (Bugbot/Codex, PR #15). The
// `had` guard keeps back-to-back clears (e.g. runEdit then the image-load backstop) to one note.
export function clearSelection({ announce = true } = {}) {
  generation++;
  const had = Boolean(getState().selection);
  if (had) setState({ selection: null });
  if (had && announce) {
    // Dynamic import: voiceSession imports this module, so a static import would be a cycle.
    import("./voiceSession.js").then((m) => m.announceSelectionCleared()).catch(() => {});
  }
}

// Shared lookup driver. Returns the selection on success, null otherwise.
async function runLocate(what) {
  const { activeImage } = getState();
  if (!activeImage) return null;

  const myGen = ++generation;
  setState({ selection: { status: "locating", label: null, box: null, polygon: null } });
  try {
    const found = await locateObject(activeImage, what);
    if (myGen !== generation) return null; // superseded by a newer tap or a clear
    // The coordinates belong to the EXACT image we asked about — if history navigation or an
    // edit swapped activeImage while the model was thinking, the result is for the wrong bitmap.
    if (getState().activeImage !== activeImage) return null;
    if (!found) {
      setState({ selection: null, error: "Couldn't identify anything there — try tapping the object itself." });
      return null;
    }
    const selection = { status: "active", ...found };
    setState({ selection });
    trackEvent("object_selected", { method: what.point ? "tap" : "voice" });
    return selection;
  } catch (err) {
    logError("select.locate", err, { by: what.point ? "point" : "query" });
    if (myGen === generation) {
      setState({ selection: null, error: `Selection failed: ${formatUserError(err)}` });
    }
    return null;
  }
}

// Pass 11: Extract the currently selected object onto a true transparent RGBA PNG via
// Nano Banana 3 native alpha transparency. Can either download the PNG or pin it straight
// into the Reference Tray ("Your items") for reuse across redesigns.
export async function cutoutSelection({ addToReferences = false, source = "ui" } = {}) {
  const { activeImage, selection, cutoutBusy, editingInFlight, studioBusy, thinkingLevel } = getState();
  if (cutoutBusy || editingInFlight || studioBusy) return false;
  if (!activeImage || selection?.status !== "active") {
    setState({ error: "Tap an object in the photo first to extract a transparent cutout." });
    return false;
  }

  setState({
    cutoutBusy: true,
    agentActivity: {
      action: "cutout",
      label: `Extracting transparent cutout of ${selection.label}…`,
      source,
      ts: Date.now(),
    },
    error: null,
  });
  try {
    const pngBlob = await extractObjectCutout(activeImage, selection, { thinkingLevel, imageSize: "2K" });
    if (addToReferences) {
      if (getState().activeImage !== activeImage) return false; // room changed while extracting
      addReference(pngBlob);
    } else {
      const slug = (selection.label || "object").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const url = URL.createObjectURL(pngBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `cutout-${slug || "item"}-${Date.now()}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    trackEvent("object_cutout", { destination: addToReferences ? "references" : "download" });
    return true;
  } catch (err) {
    logError("select.cutout", err, { addToReferences, source });
    setState({ error: `Cutout failed: ${formatUserError(err)}` });
    return false;
  } finally {
    setState({ cutoutBusy: false, agentActivity: null });
  }
}
