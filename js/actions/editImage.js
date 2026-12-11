// actions/editImage.js — the side-effect module for running an image edit.
//
// Per the state/render contract: components never call the API directly. They invoke this
// action, which flips editingInFlight, calls apiClient, and writes the result (or error)
// back through setState. This keeps all async/side-effectful work out of the render path.
//
// Pass 8: when an object is selected (state.selection active), the edit is scoped to it and the
// selection is cleared once the edit lands.
// Pass 9: targeted edits fire a ~4 s Lite DRAFT that previews in place while the full render
// finishes, and Flash edits are grounded in Google Web + Image Search (state.groundedEdits) so
// the change references real products; the grounding sources ride into the history entry.

import { getState, setState } from "../state.js";
import { editImage as apiEditImage, MODELS, resolveEditModel } from "../apiClient.js";
import { recordEdit } from "./history.js";
import { clearSelection } from "./select.js";
import { trackEvent } from "../analytics.js";
import { logError, logWarn, formatUserError } from "../logger.js";

// Run an edit against the current activeImage with the given prompt.
// Guards against concurrent edits and a missing image. Returns true on success, false otherwise
// (so the voice tool-call handler can report the outcome back to the Live agent).
export async function runEdit(prompt, { source = "ui" } = {}) {
  const { activeImage, editingInFlight, studioBusy, editingModel, thinkingLevel, referenceImages, selection, groundedEdits } =
    getState();
  if (editingInFlight || studioBusy) {
    console.warn("[editImage] edit or studio job already in flight — ignoring request.");
    return false;
  }
  if (!activeImage) {
    setState({ error: "No image loaded to edit yet." });
    return false;
  }

  const model = resolveEditModel(editingModel);
  console.log(
    `[editImage] starting edit (model=${model}, thinking=${thinkingLevel}, grounded=${groundedEdits}):`,
    prompt
  );
  const targetLabel = selection?.status === "active" ? selection.label : null;
  setState({
    editingInFlight: true,
    canvasViewMode: "photo",
    agentActivity: {
      action: "editing",
      label: targetLabel ? `Hard-masking ${targetLabel}…` : "Redesigning room…",
      source,
      ts: Date.now(),
    },
    error: null,
  });

  // Attached reference items (Pass 6/11, up to 14) ride along with EVERY edit.
  const references = referenceImages.map((r) => r.image);
  // Pass 11: include polygon as well as box so Nano Banana 3 builds a pixel-locked binary PNG mask.
  const target =
    selection?.status === "active"
      ? { label: selection.label, box: selection.box, polygon: selection.polygon }
      : null;

  // Draft preview (Pass 9, targeted edits only): a cheap 1K Lite render lands in ~4 s and shows
  // in place while the full render finishes. Fire-and-forget; failures are non-fatal.
  let editSettled = false;
  if (target) {
    apiEditImage(activeImage, prompt, MODELS.lite, references, target)
      .then(({ image }) => {
        if (!editSettled && getState().editingInFlight && getState().activeImage === activeImage) {
          setState({ draftPreview: image });
        }
      })
      .catch((err) => logWarn("editImage.draft", err?.message ?? err));
  }

  try {
    const { image, grounding, hardMasked } = await apiEditImage(activeImage, prompt, model, references, target, {
      grounded: groundedEdits,
      thinkingLevel,
    });
    console.log(
      "[editImage] edit complete:",
      image.type,
      image.size,
      "bytes",
      hardMasked ? "(hard-masked)" : "",
      grounding ? `(grounded: ${grounding.chunks.length} sources)` : ""
    );
    recordEdit(target ? `${target.label} — ${prompt}` : prompt, image, grounding);
    setState({ editingInFlight: false, draftPreview: null, agentActivity: null });
    trackEvent("edit_completed", {
      model: editingModel,
      thinking_level: thinkingLevel,
      targeted: Boolean(target),
      hard_masked: Boolean(hardMasked),
      grounded: Boolean(grounding),
      reference_count: references.length,
    });
    if (target) clearSelection();
    return true;
  } catch (err) {
    logError("editImage.run", err, { model, thinkingLevel, targeted: Boolean(target), source });
    setState({ editingInFlight: false, draftPreview: null, agentActivity: null, error: formatUserError(err) });
    return false;
  } finally {
    editSettled = true;
  }
}
