# Implementation Plan — Passes 11–13: Gemini Nano Banana 3, Architectural Drawings Studio & 3D/Blender/CAD Export

**Repository:** `/Volumes/twoedge/Dev/interiors` (`https://github.com/archinet-dev/interiors`)
**Deployment:** Replit (`https://replit.com/@BryanRice/interiors` → `https://outlouddesign.replit.app`)
**Date:** 2026-12-11

## Pre-Code Verification (Completed)
- [x] Verify SMB workspace `/Volumes/twoedge/Dev/interiors` is readable, writable, and runs Bun `1.3.14`
- [x] Pull latest upstream Replit commit (`8ff0c0c`, `js/analytics.js`)
- [x] Research `gemini-nano-banana-3`, `gemini-nano-banana-2.1`, `gemini-4-live`, `gemini-4-hydrogen` via Firecrawl
- [x] Live-probe API contracts against `.env` `GEMINI_API_KEY`:
  - `gemini-nano-banana-3` edit + `googleSearch` (`webSearch` + `imageSearch`) + `thinkingConfig` (`minimal`|`medium`|`high`) — 200 OK
  - `gemini-nano-banana-3` direct upscale (`imageConfig.task: "UPSCALE"`, image-only input, omit `aspectRatio`) — 200 OK
  - `gemini-nano-banana-3` native RGBA transparency (`imageConfig.background: "transparent"`) — 200 OK (`image/png`)
  - `gemini-nano-banana-3` hard binary-PNG mask editing (`Part.imageMetadata.referenceType: "BASE_IMAGE" | "MASK"`) — 200 OK
  - `gemini-nano-banana-3` layered SVG (`imageConfig.task: "SVG_LAYERING"`) — 200 OK (`image/svg+xml` + `image/png`)
  - `gemini-nano-banana-2.1` fast edit — 200 OK
  - `gemini-4-hydrogen` vision detection (`thinkingLevel: "low"`) — 200 OK
  - `gemini-4-live` WebSocket handshake with `proactivity: { proactiveVideo: true }` — `setupComplete`
- [x] Consult `modern-web-guidance` (`dialog`, `tabs`) for accessible modal dialog and tabbed studio patterns

---

## Pass 11 — Nano Banana 3 + Gemini 4 Core Upgrade
**Goal:** Modernize every AI model in the app to the December 2026 generation, unlock Nano Banana 3's core editing capabilities (hard binary masks, thinking depth, 14 references, direct 2K/4K/8K upscaling, panoramic ratios, transparent RGBA object cutouts), and upgrade Live voice + vision detection to Gemini 4.

### Acceptance Criteria
1. Default edit uses `gemini-nano-banana-3` with configurable Thinking depth (`minimal` / `medium` default / `high`) and Google Web + Image Search grounding enabled on both `nano3` and `fast` (`gemini-nano-banana-2.1`).
2. Tap-to-select uses `gemini-4-hydrogen` (`thinkingLevel: "low"`); when editing with `gemini-nano-banana-3`, a pixel-exact binary PNG mask (`BASE_IMAGE` + `MASK`) locks unmasked pixels (with automatic fallback to bounding-box prompt scoping if base image exceeds 2K budget or on `fast`/`lite`).
3. Selection bar includes a **✂ Cutout PNG** action that extracts the tapped object as a true transparent RGBA PNG (downloadable or pinnable straight into `<reference-tray>`).
4. Reference tray supports up to **14** reference images (matching Nano Banana 3's limit).
5. Export dialog uses Nano Banana 3 direct upsampling (`task: "UPSCALE"`) for Original-ratio `2K`, `4K`, and **`8K`** (auto-chaining `1K → 2K → 8K` when source < 2K patch budget), plus panoramic aspect ratios (`4:1`, `1:4`, `21:9`) for generative expand.
6. Live voice session uses `gemini-4-live` with Proactive Video enabled during walk-around camera scans.
7. Server proxy supports long-running 8K / SVG / layer requests (`idleTimeout: 255`) and `@google/genai` import map is updated to `3.9.0`.

### Risk Register
- **R1 (8K / hard-mask input limits):** NB3 rejects 8K direct upscale on <2K inputs and hard masks >2K patch budget → *Mitigation:* inspect decoded bitmap dimensions client-side; chain `2K → 8K` automatically for small inputs, and gracefully fall back from hard mask to bounding-box prompt when base image exceeds 2K patch budget.
- **R2 (Bun proxy timeout on 8K/SVG/layers):** Bun's default 10s `idleTimeout` kills long upstream requests → *Mitigation:* set `idleTimeout: 255` on `Bun.serve()`.
- **R3 (Legacy stored settings):** Users with `editingModel: "flash" | "pro"` in memory or defaults → *Mitigation:* map `"flash"` → `"fast"`, `"pro"` → `"nano3"` cleanly in `apiClient.js`.

### Tasks
- [x] Update `server/index.js`: add `idleTimeout: 255` for long NB3 renders
- [x] Update `index.html`: bump `@google/genai` import map to `3.9.0`; update Settings popover (`Nano Banana 3` default + `Nano Banana 2.1 Fast` + Thinking depth selector + Grounding on both); add `8K` & panoramic ratios in Export dialog; add `✂ Cutout` + `📐 Studio` topbar/selection buttons
- [x] Update `js/state.js`: add flat keys `thinkingLevel: "medium"`, `cutoutBusy: false`, `studioBusy: false`, `studioTab: "drawings"`, `studioScaleMeters: 2.7`, `studioDrawing: null`, `studioLayers: []`, `studio3d: null`; change default `editingModel: "nano3"`
- [x] Update `js/apiClient.js`: migrate `MODELS` (`nano3`, `fast`, `lite`, `vision`), implement `buildBinaryMaskPng()`, hard-mask `editImage()`, `upscaleImage()` (direct `UPSCALE` with 2-step 8K chain), `extractObjectCutout()` (transparent RGBA), and `gemini-4-hydrogen` (`thinkingLevel: "low"`) `locateObject()`
- [x] Update `js/actions/editImage.js`, `js/actions/exportImage.js`, `js/actions/references.js` (`MAX_REFERENCES = 14`), `js/actions/select.js` (add `cutoutSelection()`), `js/actions/voiceSession.js` (`gemini-4-live` + `proactivity: { proactiveVideo: true }`)
- [x] Update `js/settings.js`, `js/export.js`, `js/main.js`, `styles.css`

---

## Pass 12 — Architectural Drawings & Decomposed Layer Studio
**Goal:** Give interior designers and architects one-click generation of editable vector architectural drawings (**Floor Plan**, **Interior Elevation**, **Reflected Ceiling / Lighting Plan**, **Axonometric Cutaway**) via Nano Banana 3 `SVG_LAYERING`, exportable as **`.svg`**, **AutoCAD / Revit 2D `.dxf`**, **`.png`**, and **Printable Architectural Sheet (PDF/Print)** — plus **Scene Layer Decomposition** (3–6 registered RGBA PNGs) for Photoshop/Figma/layer workflows.

### Acceptance Criteria
1. Clicking **📐 Studio** in the top bar opens a native modal `<dialog id="studio-dialog">` with accessible tabs (`Drawings`, `Layers`, `3D & Blender`) following `modern-web-guidance` `dialog` & `tabs` rules (`overscroll-behavior: contain`, `closedby="any"` + fallback, `aria-selected` border underline, `hidden="until-found"`).
2. In **Drawings**, selecting a drawing type (Floor Plan, Interior Elevation, Reflected Ceiling Plan, Axonometric Cutaway) + optional real-world scale reference (e.g. ceiling height `2.7 m` / `9 ft`) calls Nano Banana 3 `task: "SVG_LAYERING"` (plus optional Gemini 4 Hydrogen FF&E dimension/finish notes) and previews the live vector SVG + PNG.
3. Users can download:
   - **Editable Layered `.svg`** (direct `image/svg+xml` with `<g>` layers and `<text>`)
   - **AutoCAD / Revit `.dxf`** (zero-dep client-side SVG → ASCII DXF R12/R2000 converter mapping `<g>` groups to DXF `LAYER`s, paths/lines/rects/circles/polygons to `LINE`/`LWPOLYLINE`/`CIRCLE`, and `<text>` to `TEXT`, scaled to real-world meters/feet!)
   - **High-Res `.png`** preview
   - **Print / Save PDF Architectural Sheet** (clean title block with room photo, drawing, scale, and finish notes)
4. In **Layers**, clicking **Split Room into Layers** calls Nano Banana 3 layer decomposition to produce 3–6 full-canvas registered RGBA PNGs (Layer 0 inpainted architectural shell + isolated furniture/decor/lighting layers) with per-layer visibility toggles, live canvas re-composite preview, and individual PNG download.

### Tasks
- [x] Add `generateLayeredDrawing()` and `decomposeRoomLayers()` to `js/apiClient.js`
- [x] Create `js/cad/svgToDxf.js` — zero-dep pure ES2024 SVG-to-AutoCAD DXF converter (supports `<line>`, `<rect>`, `<circle>`, `<ellipse>`, `<polygon>`, `<polyline>`, `<path>` M/L/H/V/C/Q/Z sampling, `<text>`, transforms, `<g>` layer names, real-world scale calibration)
- [x] Create `js/actions/studio.js` — side-effect actions for generating architectural drawings, downloading SVG/DXF/PNG/Print Sheet, and decomposing room layers
- [x] Create `js/studio.js` — wires `<dialog id="studio-dialog">`, accessible tabs, drawing preview, layer stack toggles, and scale calibration UI
- [x] Add unit tests (Bun test script in `tests/cad.test.js`) verifying SVG→DXF entity & layer generation (red → green → refactor)

---

## Pass 13 — 3D Perception (Metric Depth + 3D Normals) & Blender / Revit / AutoCAD Export Pack
**Goal:** Turn any room design into a real metric-scaled 3D asset & Blender pipeline using Nano Banana 3's **Promptable Dense Visual Perception** (monocular metric depth + camera-space 3D surface normals) decoded right in the browser.

### Acceptance Criteria
1. In the Studio **3D & Blender** tab, users can choose glass/mirror steering (**First-surface glass/mirrors** for architectural walls vs. **Through-glass** depth) and optional ceiling-height calibration, then generate pixel-aligned lossless PNG **Metric Depth** and **Camera-Space 3D Surface Normals** maps via `gemini-nano-banana-3`.
2. An interactive zero-dep **WebGL2 / Canvas 3D Preview** lets users:
   - Toggle between **3D Orbit Mesh/Point Cloud**, **Live Relighter** (move a 3D point light across the room in real time using the decoded depth + normal G-buffer!), **Depth Map**, and **Normal Map** views.
3. One-click downloads (zero npm deps):
   - **`.obj` + `.mtl`** textured, metric-scaled 3D mesh with vertex normals & UVs (importable directly into Blender, AutoCAD, Rhino, SketchUp)
   - **`.glb`** binary glTF 2.0 3D scene with embedded room texture + normals
   - **`.ply`** colored metric 3D point cloud (for Blender / Autodesk ReCap / CloudCompare)
   - **`build_room_in_blender.py`** self-contained Blender 4.x/5.x Python script that imports the room albedo + depth + normal PNGs, builds the calibrated metric mesh + PBR Principled BSDF shader + matched perspective camera + architectural room bounding box, and includes ready-to-call export helpers for **Revit (`.fbx` / `.ifc` via Bonsai)** and **AutoCAD (`.dxf` / `.obj`)**
   - Raw lossless **Metric Depth PNG** & **3D Normals PNG**

### Tasks
- [x] Add `generatePerceptionMap(blob, kind, opts)` (`"depth"` | `"normals"`) to `js/apiClient.js` using Google DeepMind's exact rainbow metric depth and camera-space normal RGB contracts
- [x] Create `js/cad/perception3d.js` — deterministic browser decoders for NB3 rainbow metric depth PNG → float32 meters & camera-space normal PNG → unit XYZ vectors, plus discontinuity filtering (removes flying pixels at depth edges!), mesh triangulation, and exporters for **OBJ+MTL**, **binary GLB (glTF 2.0)**, **PLY**, and **`build_room_in_blender.py`**
- [x] Create `js/components/room-3d-viewer.js` — zero-dep custom element (`<room-3d-viewer>`) with interactive WebGL2 real-time point-light relighting + 3D orbit point-cloud/mesh viewer (with graceful 2D Canvas fallback if WebGL2 unavailable)
- [x] Wire 3D tab in `js/actions/studio.js` and `js/studio.js`; register all new files in `sw.js` (`smv-shell-v13`)
- [x] Add unit tests in `tests/cad.test.js` for rainbow depth decoding, normal decoding, OBJ/PLY/GLB binary header validity, and Blender Python script generation

---

## QA, Browser Testing, Docs & Deployment
- [x] Run Bun unit tests (`tests/cad.test.js`) and verify all pass
- [x] Start local Bun server and run end-to-end browser verification via Playwright / browser checks (console errors = 0, live NB3 edit, hard-mask tap-to-select, cutout, Studio SVG+DXF drawing, Studio 3D depth/normals + WebGL preview + Blender/OBJ/GLB export, keyboard navigation, dark mode, reduced motion)
- [x] Delegate QA code review to a subagent and fix any findings
- [x] Write Pass Reports: `docs/passes/PASS_11.md`, `docs/passes/PASS_12.md`, `docs/passes/PASS_13.md`
- [x] Update `README.md`, `docs/decisions.md`, `docs/VERIFICATION_REPORT.md`, `AGENTS.md`, and `CLAUDE.md` (keep `AGENTS.md` and `CLAUDE.md` strictly in sync!)
- [x] Commit cleanly and push to `origin/main` (`https://github.com/archinet-dev/interiors`)
- [x] Sync / publish updated app to Replit (`https://replit.com/@BryanRice/interiors` → `https://outlouddesign.replit.app`) via Replit MCP and verify live status


---

## Pass 14 — Responsive Architectural Workbench, Live Layering Prompt & Agent UI Choreography
**Goal:** Keep the mobile-first single-column experience intact on narrow screens (`< 960px`) while progressively enhancing large tablets and desktops (`>= 960px`) into a state-of-the-art, full-viewport Architectural Studio Workbench showcasing HTML5, CSS Container Queries (`@container`), `:has()`, `@starting-style`, View Transitions, interactive 3D exploded RGBA layer stacks, an automatic desktop layering prompt, and real-time Gemini 4 Live agent UI choreography.

### Acceptance Criteria
1. **Mobile-first preserved (`375px`):** Single-column layout, compact chips, zero horizontal overflow, full touch usability unchanged.
2. **Desktop / Large Tablet Workbench (`>= 960px` & `1440px`):**
   - When a photo is loaded, CSS `:has()` collapses the header into a sleek single-row studio bar and expands `.workspace` into a full-viewport two-column split: dominant **Hero Stage** (left, ~65–70% width, large image canvas + timeline filmstrip + actions) and **Docked Studio Inspector** (right, `container-type: inline-size`) exposing Voice Co-Pilot, Nano Banana 3 Layers, CAD/3D Quick-Launch, Directions, Reference Tray (up to 14), and Real Matches inline.
   - CSS `@container` queries adapt `.dir-grid`, `<voice-indicator>`, `<reference-tray>`, `<edit-history>`, and inspector controls cleanly to their container widths (not viewport guesses).
3. **Desktop Layering Prompt & Interactive Layer Stage:**
   - On wide screens (`>= 960px`), loading a room photo shows a non-blocking **Layer this room?** prompt card offering one-click Nano Banana 3 4-layer RGBA decomposition (dismissible per photo).
   - Once layered, users can toggle individual layers, **Solo** a layer, switch the main Hero Stage into **Live Layered Canvas** or **3D Exploded Layer Stack** (CSS 3D isometric depth fan of all 4 RGBA layers), download individual PNGs, download the visible composite PNG, or export the full layered pack (all PNGs + JSON layer manifest).
4. **Live Agent UI Choreography & Studio Tools:**
   - Gemini 4 Live (`js/actions/voiceSession.js`) gains `decomposeLayers`, `generateDrawing`, `generate3dModel`, and `extractCutout` function tools alongside `editImage`.
   - `state.agentActivity` drives purposeful animations on the affected surface (hairline canvas scan beam during edits, live Agent Action HUD pill, Inspector panel focus highlight, smooth `@starting-style` entrances, View Transitions on image/layer swaps) for both voice and button/tap actions.
5. **Modern CSS & Craft Floor Compliance:**
   - `@starting-style` + `transition-behavior: allow-discrete` + `overlay` top-layer transitions on `<dialog>` / `[popover]` (with JS exit fallback and `prefers-reduced-motion` path).
   - Consistent inline SVG icons (replacing toolbar emojis), themed browser surfaces (`::selection`, `caret-color`, `accent-color`, thin scrollbars, `tabular-nums`), zero kicker-above-heading violation, all functional text `>= 11px`.
   - Zero console errors across mobile (`390×844`) and desktop (`1440×900`) Playwright verifications, plus QA review and Replit deploy.

### Tasks
- [x] Extend `js/state.js` with flat keys `layerPromptDismissed`, `canvasViewMode` (`'photo' | 'layers' | 'exploded'`), `agentActivity`, `inspectorTab` (`'design' | 'layers' | 'studio'`)
- [x] Extend `js/actions/studio.js` (`dismissLayerPrompt`, `setCanvasViewMode`, `soloLayer`, `exportLayeredPack`, `setInspectorTab`) and `js/actions/voiceSession.js` (register Studio tools + emit `agentActivity` choreography events)
- [x] Refactor `index.html` & `styles.css` with semantic `.hero-stage` + `.studio-inspector` workbench containers, CSS Container Queries, `:has()` state layout, `@starting-style` top-layer animations, consistent SVG icons, and 3D exploded layer stack stage
- [x] Wire live desktop layer prompt, docked inspector, on-canvas layer composite + 3D exploded view, and agent choreography HUD in `js/main.js`, `js/studio.js`, `js/components/voice-indicator.js`, and `sw.js` (`smv-shell-v14`)
- [x] Run unit tests, mobile + desktop Playwright E2E + visual screenshots (`390×844` and `1440×900`), Impeccable detect scan, and QA subagent review
- [x] Update `README.md`, `AGENTS.md`, `CLAUDE.md`, `docs/passes/PASS_14.md`, push to GitHub, and publish to Replit

---

## Pass 15 — Layering 500 Root-Cause Fix (Media Offload + Signature Stripping) & End-to-End Error Logging
**Root Cause Verified (2026-12-11):**
- Live deployment logs + local probe proved `gemini-nano-banana-3` attaches massive `thoughtSignature` fields (~15–21 MB per layer) alongside 4×2K PNGs, producing **89–110 MB** JSON responses (`200` on Bun, rejected with empty `500 text/html` by Replit Autoscale / Cloud Run's 32 MiB HTTP response cap).
- Additionally, large single images (e.g. 8K direct upscales) can exceed 32 MiB when base64-encoded inside JSON.

### Acceptance Criteria
1. **Layering succeeds reliably on Replit (`https://outlouddesign.replit.app`):**
   - Server strips unused `thoughtSignature` & `thought: true` inline image blobs when `x-smv-optimize: 1` is sent, cutting ~60–84 MB of dead JSON weight on every 4-layer call (and >55% on regular edits).
   - Server offloads large inline image payloads (`> 2 MB` each or total response `> 6 MB`) into an ephemeral bounded binary store served at `/api/media/:id` with HTTP `Range` support (`206 Partial Content`), shrinking the `/api/genai/*` JSON response from ~110 MB to ~2 KB and enabling chunked downloads even for 8K PNGs.
   - `js/apiClient.js` transparently resolves `__SMV_MEDIA__:<id>` sentinel parts in parallel (using `Range` chunks when `> 16 MB`) and skips `part.thought` images.
   - Live Playwright test on `https://outlouddesign.replit.app/` (including reloaded/restored saved image) completes 4-layer decomposition with `0` console errors and `200` responses.
2. **Robust End-to-End Error Logging & Hardened Error Handling:**
   - Structured server logs with correlation `reqId` (`x-request-id`), model/path, request/response byte counts, stripped/offloaded stats, duration, and sanitized upstream error bodies on status `>= 400` or upstream fetch failures (returning clean JSON `502` instead of opaque `500`).
   - New `POST /api/client-log` endpoint (16 KB size cap, rate-limited, sanitized) + `js/logger.js` module capturing `window.error`, `unhandledrejection`, and caught app/API/voice/studio/IDB errors and forwarding them cleanly to backend logs via `fetch(..., { keepalive: true })` / `sendBeacon`.
   - Human-readable `formatUserError()` parsing opaque `@google/genai` `ApiError` JSON blobs into clear messages.

### Tasks
- [x] Write failing unit tests in `tests/server.test.js` (TDD Red) for signature stripping, media offload + Range serving, client-log sanitization/limits, and `formatUserError`
- [x] Create `server/proxyUtils.js` (pure helpers for signature stripping, bounded TTL media offload store + HTTP Range slicer, structured request/error logging, and client-log validation/rate-limiter) and integrate into `server/index.js`
- [x] Create `js/logger.js` (structured client logger + global `error`/`unhandledrejection` hooks + `POST /api/client-log` reporter + `formatUserError`) and wire across `js/main.js`, `js/apiClient.js`, `js/actions/*`, `js/studio.js`, `js/components/*`, `js/pwa.js`, and `sw.js` (`smv-shell-v15`)
- [x] Run unit tests (TDD Green), syntax checks, local Playwright E2E (including layering + client-log forwarding verification), and delegate QA subagent code review
- [x] Update `docs/passes/PASS_15.md`, `README.md`, `AGENTS.md`, `CLAUDE.md`, `docs/decisions.md`, push to GitHub, deploy to Replit, and run live Playwright layering + client-log verification against `https://outlouddesign.replit.app/`

---

## Pass 16 — Pixel-Locked Layer Alignment & Optical Auto-Registration
**Root Causes Verified Quantitatively in Browser (2026-12-11):**
1. Forcing `aspectRatio: nearestSupportedRatio(w, h)` in `decomposeRoomLayers` caused non-standard aspect ratios (`1500×1050`, `1.43:1` → `3:2`) to shift Layer 0 by `-44px` and drift foreground layers up to `+162px` (`14.17%` mismatch), whereas omitting `aspectRatio` lets Nano Banana 3 preserve the exact input aspect ratio (`1.4286 → 1.4281`).
2. Even on exact `4:3` photorealistic rooms, Nano Banana 3 occasionally enlarges/shifts an isolated single-object layer (e.g., Layer 1 sofa scaled ~1.35×, `14.67%` mismatch, crashing into adjacent lamp & plant).
3. Physical z-order put rugs above seating (covering sofa legs).

### Acceptance Criteria
1. `decomposeRoomLayers` omits forced `aspectRatio` (preserving exact input ratio), uses `thinkingLevel: "high"` (unless minimal? actually always at least `"high"` for dense multi-layer spatial registration per NB3 docs), uses physically correct back-to-front z-order (`Shell → Rugs/Wall Art → Primary Seating → Coffee Tables/Lighting/Plants`), and explicitly anchors transparent margins.
2. Zero-dep `js/cad/layerAlign.js` performs deterministic coarse-to-fine `(scale, dx, dy)` optical registration of returned foreground RGBA layers (and `(dx, dy)` check on Layer 0) against the ground-truth source photo, leaving already-aligned layers untouched and snapping drifted/enlarged layers back to ±1–2px accuracy.
3. Re-running all 3 live browser calibration images (`calib-16x9.png`, `calib-odd-143.png`, `calib_photo_room.jpg`) on `https://outlouddesign.replit.app/` achieves tight pixel registration (`< 3%` mismatch on odd-ratio & photorealistic rooms, zero blown-up sofa overlap).

### Tasks
- [ ] Write failing unit tests in `tests/layerAlign.test.js` (TDD Red) for identity no-op, translation recovery, and scale+translation recovery (e.g., 1.35× enlarged foreground layer)
- [ ] Create `js/cad/layerAlign.js` (pure pixel-buffer matcher + full-res Canvas warp) and integrate into `decomposeRoomLayers` in `js/apiClient.js`; update z-order labels, prompt, omit `aspectRatio`, use `high` thinking, and register in `sw.js` (`smv-shell-v18`)
- [ ] Run unit tests (TDD Green), QA subagent review, push to GitHub, and publish to Replit
- [ ] Re-run live Playwright browser alignment benchmarks across all 3 calibration rooms on `https://outlouddesign.replit.app/` and compare Before vs After metrics & visual diff heatmaps
- [ ] Update `docs/passes/PASS_16.md`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `docs/decisions.md`
