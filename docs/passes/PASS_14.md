# Pass 14 — Responsive Architectural Workbench, Live Layering Prompt & Agent UI Choreography

**Status:** Complete ✅ (verified 2026-12-11 on mobile `390×844` and desktop `1440×900` with live Nano Banana 3 4-layer RGBA decomposition, zero console errors, and QA review).

## 1. Goal

Preserve the clean mobile-first single-column experience (`< 960px`) while progressively enhancing large tablets and desktops (`>= 960px`) into a full-viewport **Architectural Studio Workbench** powered by modern HTML5 and CSS (`@container`, `:has()`, `@starting-style`, `transition-behavior: allow-discrete`, `overlay`, View Transitions, and CSS 3D isometric layer stacks). Automatically invite desktop users to decompose rooms into 4 editable RGBA layers with Nano Banana 3, present and export those layers directly on the main workbench, and choreograph visible UI motion whenever the Gemini 4 Live voice agent or user triggers edits, layers, CAD drawings, 3D models, or cutouts.

## 2. Acceptance Criteria Verification

1. **Mobile-first preserved (`390×844`):**
   - Single-column layout, compact 36px studio header once a photo loads, zero horizontal overflow (`overflowX: false`), desktop layering banner and inspector tabs hidden, quick suggestion chips visible, full touch usability intact. ✅
2. **Desktop / Large Tablet Architectural Workbench (`>= 960px` & `1440×900`):**
   - CSS `:has()` collapses the marketing intro headline once a photo is loaded and transforms `.workspace` into a 2-column full-viewport workbench (`Hero Stage` `943×514` edge-to-edge on left + `Docked Studio Inspector` `418px` rail on right), with the selection bar, filmstrip, and actions cleanly above the 900px fold (`actionsBottom: 799`). ✅
   - CSS `@container` queries (`workspace`, `stage`, `inspector`, `voice`) adapt direction cards, voice co-pilot layout, and inspector panels to their own container widths. ✅
   - `<before-after>` compare slider matches hero stage height cleanly (`516px`). ✅
3. **Desktop Layering Prompt & Interactive Layer Stage:**
   - Loading a room on desktop displays the dismissible **"Layer this room with Nano Banana 3?"** prompt card in the docked Inspector. ✅
   - Clicking **Split into 4 Layers** runs live Nano Banana 3 decomposition, populates both the docked Inspector and Studio modal layer decks with toggle/Solo/individual PNG controls, reveals the `Photo · Layers · 3D Stack` stage switcher, and renders both the live on-canvas RGBA composite and the interactive **CSS 3D Isometric Exploded Layer Stack** (click any plane to solo; flattens to a 2×2 grid under `prefers-reduced-motion`). ✅
   - **Export Layered Pack (PNGs + JSON)** downloads all 4 registered PNGs plus `layers-manifest.json` alongside single-layer PNG and visible-composite PNG exports. ✅
4. **Live Agent UI Choreography & Expanded Gemini 4 Live Tools:**
   - Registered `decomposeLayers`, `generateDrawing`, `generate3dModel`, and `extractCutout` on Gemini 4 Live (`js/actions/voiceSession.js`) alongside `editImage`, with stale-session guards (`target !== session`). ✅
   - `state.agentActivity` drives the hairline `.scan-beam` sweep, floating `.agent-hud` status pill with rotating SVG indicator, canvas focus border, and docked CAD/3D card `data-agent-focus` highlight during both voice and UI actions. ✅
5. **Modern CSS, Accessibility & Zero-Error Verification:**
   - `@starting-style` + `transition-behavior: allow-discrete` + `overlay` top-layer transitions on `<dialog>` and `[popover]`; `focusgroup` + arrow-key tab navigation + `beforematch` reveal; consistent inline SVG icons; `--on-accent` WCAG contrast token in light & dark mode; `0` console errors across Playwright desktop & mobile runs; `7/7` Bun unit tests passing. ✅

## 3. Risk Register & Mitigations

| Risk | Mitigation |
|------|------------|
| `zoomPan.js` pointer capture intercepts clicks on 3D Exploded plane buttons, or `selectionOverlay.js` taps fire in Layers/3D mode | Both modules bail early whenever `viewMode !== "photo"` or the target is inside a `<button>`, and `zoomPan` resets zoom when leaving Photo mode. |
| Desktop `object-fit: contain` mismatches `selectionOverlay.js` `cover` math | `placeOverlay()` inspects `getComputedStyle(img).objectFit` and uses `Math.min` for `contain` vs `Math.max` for `cover`, re-running on breakpoint changes. |
| Blob-URL leaks when re-splitting layers or switching modes | `clearExplodedStack()` revokes all `explodedUrls` on any Blob-identity change or clear, and zeroing canvas dimensions frees pixel buffers when layers clear. |
| Stale async jobs or voice sessions clearing state of newer jobs | Monotonic `studioJobGen` counter in `js/actions/studio.js`, `target !== session` checks in `drainToolCalls()`, and cross-action `studioBusy` guards in `editImage.js`/`select.js`. |

## 4. File Manifest

- **Modified:** `index.html`, `styles.css`, `js/state.js`, `js/main.js`, `js/studio.js`, `js/zoomPan.js`, `js/selectionOverlay.js`, `js/actions/setPhoto.js`, `js/actions/editImage.js`, `js/actions/select.js`, `js/actions/studio.js`, `js/actions/voiceSession.js`, `js/components/before-after.js`, `js/components/voice-indicator.js`, `sw.js` (`smv-shell-v14`), `README.md`, `AGENTS.md`, `CLAUDE.md`, `PLAN.md`, `docs/decisions.md`.
- **Added:** `docs/passes/PASS_14.md`.
