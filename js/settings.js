// settings.js — wire the native Settings popover to state.
//
// The popover markup lives in index.html and uses the platform Popover API (popovertarget), so
// light-dismiss, Esc, and focus are handled by the browser. This module only mirrors the model
// choice into state and keeps the radios in sync if state changes elsewhere.

import { getState, setState, subscribe } from "./state.js";

const modelRadios = document.querySelectorAll('input[name="edit-model"]');
const thinkingRadios = document.querySelectorAll('input[name="thinking-level"]');
const groundedToggle = document.getElementById("grounded-toggle");

// User picks a model → store it ('nano3' | 'fast').
for (const radio of modelRadios) {
  radio.addEventListener("change", () => {
    if (radio.checked) setState({ editingModel: radio.value });
  });
}

// Pass 11: User picks NB3/NB2.1 thinking depth ('minimal' | 'medium' | 'high').
for (const radio of thinkingRadios) {
  radio.addEventListener("change", () => {
    if (radio.checked) setState({ thinkingLevel: radio.value });
  });
}

// Real-products grounding (Pass 9/11) — supported on both Nano Banana 3 and 2.1.
groundedToggle.addEventListener("change", () => setState({ groundedEdits: groundedToggle.checked }));

// Keep the controls reflecting state (e.g. on restore).
function sync(state) {
  for (const radio of modelRadios) radio.checked = radio.value === state.editingModel;
  for (const radio of thinkingRadios) radio.checked = radio.value === state.thinkingLevel;
  groundedToggle.checked = state.groundedEdits;
}
subscribe(sync);
sync(getState());
