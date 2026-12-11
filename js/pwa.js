// pwa.js — register the service worker (installable, offline shell).
// The SW only caches the navigation shell; all inference traffic (/api/*) bypasses it.

import { getState } from "./state.js";
import { logWarn } from "./logger.js";

if ("serviceWorker" in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded) return;
    const s = getState();
    // Avoid interrupting an active edit, studio render, or live voice call.
    if (s.editingInFlight || s.studioBusy || s.exportBusy || s.voiceActive) return;
    reloaded = true;
    location.reload();
  });

  addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(
      (reg) => {
        console.log("[pwa] service worker registered:", reg.scope);
        reg.update().catch(() => {});
      },
      (err) => logWarn("pwa.register", err)
    );
  });
}
