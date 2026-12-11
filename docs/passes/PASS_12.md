# Pass 12 — Architectural Drawings & Decomposed RGBA Layer Studio

**Goal:** Turn any room design into editable CAD/architectural deliverables using Nano Banana 3's **Layered SVG generation (`task: "SVG_LAYERING"`)**, **Gemini 4 Hydrogen** architectural specifications, a zero-dependency **SVG → AutoCAD/Revit `.dxf`** converter, and **4-layer RGBA Scene Decomposition**.

## 1. Acceptance Criteria

- [x] **📐 Studio** button in the top bar opens a native modal `<dialog id="studio-dialog" closedby="any">` following `modern-web-guidance` (`overscroll-behavior: contain` on `dialog:modal` & `dialog::backdrop`, Safari light-dismiss fallback, `returnValue` reset on close).
- [x] Accessible single-row tablist (`role="tablist"`, `focusgroup="tablist nomemory"`, arrow-key fallback, border-underline indicator on `aria-selected="true"`, `hidden="until-found"` panels with `beforematch` sync).
- [x] **CAD Drawings** tab generates 2D Floor Plan, Interior Wall Elevation, Reflected Ceiling & Lighting Plan (RCP), or Axonometric Cutaway via `gemini-nano-banana-3` (`SVG_LAYERING`) alongside Gemini 4 Hydrogen room dimensions & FF&E finish notes.
- [x] Calibrated **Ceiling height (m / ft)** scales AutoCAD/Revit `.dxf` coordinates cleanly in Meters, Feet, or Millimeters (`$INSUNITS` 6 / 2 / 4, Y-up CAD coordinates, named `<g>` layers mapped to AutoCAD `LAYER` table & ACI colors).
- [x] One-click downloads for **AutoCAD / Revit `.dxf`**, **Layered `.svg`**, **`.png`**, and **Printable Architectural Title-Block Sheet (PDF via Print)** with safe DOM construction (no `innerHTML` on model strings).
- [x] **RGBA Layers** tab splits the room into 4 full-canvas registered PNG layers (Layer 0 inpainted architectural shell + 3 transparent foreground furniture/casegoods/decor layers), with live visibility toggles, canvas re-compositing, and per-layer or composite PNG download.
- [x] Unit-tested (`tests/cad.test.js`): 3/3 `svgToDxf` tests pass (DXF structure, entities/scaling, Y-flip & feet conversion).

## 2. Risk Register

| Risk | Mitigation | Outcome |
|------|------------|---------|
| R1: SVG `<path>` curves (Cubic/Quadratic/Arc) missing in simple DXF exporters | Implemented full `M/L/H/V/C/S/Q/T/A/Z` path parser with adaptive subdivision + affine `transform` stack in `js/cad/svgToDxf.js` | Verified in unit tests |
| R2: Model-returned SVG or specs text injected unsafely via `innerHTML` | Preview renders SVG via Blob `URL.createObjectURL` into `<img>`, and Print Sheet builds all DOM nodes via `textContent` (constraint H3) | Zero `innerHTML` on model data |
| R3: `SVG_LAYERING` / 4-layer decomposition exceeds short server timeouts | Bun `idleTimeout: 255` + live status banner + busy button lock | Verified live |

## 3. File Manifest

| File | Change | Why |
|------|--------|-----|
| `js/cad/svgToDxf.js` | added | Zero-dep SVG → AutoCAD/Revit R2000 `.dxf` converter with layer mapping & unit calibration |
| `js/actions/studio.js` | added | Side-effect actions for architectural drawings, DXF/SVG/PNG/Print Sheet export, and 4-layer RGBA decomposition |
| `js/studio.js` | added | Studio modal dialog, accessible tabs, drawing preview, and live layer compositor UI |
| `js/apiClient.js` | modified | `generateLayeredDrawing()`, `generateArchitecturalNotes()`, `decomposeRoomLayers()` |
| `js/state.js` | modified | Flat studio keys (`studioBusy`, `studioStatus`, `studioTab`, `studioScaleMeters`, `studioDrawing`, `studioLayers`) |
| `index.html`, `styles.css`, `js/main.js`, `sw.js` | modified | Studio button, modal markup/styles, entrypoint wiring, service worker shell v13 |
| `tests/cad.test.js` | added | Bun unit test suite for `svgToDxf` & 3D perception exporters |
