# Space Makeover Visualizer

A framework-free, device-aware web app that lets you photograph a room and redesign it in
real time by talking to a live voice agent that sees the photo, suggests changes, and edits
the image on command.

Built as a vertical-slice walking skeleton — the app is fully runnable after every pass. See
`PROMPT.md` for the full spec; per-pass reports, the pre-code verification, design tokens,
wireframes, and the architectural-decision log live under `docs/`.

## Running locally

The app talks only to a local Bun proxy that injects the Gemini API key server-side — the key
never enters the client bundle (constraint H1). No build step.

```bash
# 1. Put your key in .env (git-ignored):  GEMINI_API_KEY=...  (Bun auto-loads .env)
# 2. Start the server (Bun >=1.2, zero dependencies):
bun run start          # or: bun server/index.js   (bun --watch server/index.js for auto-reload)
# 3. Open http://localhost:5173/
```

The camera/clipboard features in later passes require a secure context (localhost qualifies).

## Prototype hosting

The prototype is hosted on **Replit** (see `.replit`): **https://outlouddesign.replit.app**.
Replit publishes directly to `main` ("Published your App" commits), so pull before starting
local work. The key lives in Replit Secrets, never in the repo.

## Tech stack

Vanilla JS (ES2024+ modules), HTML5, CSS only on the front end — no framework, no bundler. The
only client dependency is `@google/genai` (loaded as ESM via an import-map). The backend runtime
is **Bun ≥1.2** (H6): the dev server + proxy (`server/index.js`) use `Bun.serve()` / `Bun.file()`
and Bun's automatic `.env` loading — no Node, no npm packages.

## Architecture

- `state.js` — flat pub/sub store (getState / setState / subscribe), rAF-batched renders.
- `apiClient.js` — the single chokepoint for all `@google/genai` calls; pointed at the proxy.
- `actions/*` — side-effect modules; the only place that calls the API and then `setState`.
- `main.js` — wires UI ↔ state, renders, owns Blob-URL lifecycle and View Transitions.
- `server/index.js` — Bun (`Bun.serve()`) static server + transparent Gemini proxy (key injected from env).

---

## Capability Ledger

### Pass 0 — Walking Skeleton ✅
- **Frontend:** `index.html` loads a hardcoded sample room photo in a centered card with one
  "Try a sample edit" button. Tokens from the wireframes; reduced-motion respected.
- **State:** `state.js` flat store — frozen snapshots, shallow merge, rAF-batched notify.
- **API:** `apiClient.js` wraps `@google/genai` (`gemini-3.1-flash-image-preview`), exports
  `editImage(blob, prompt)`; routed through the local proxy.
- **Action:** `actions/editImage.js` runs the edit and updates state.
- **Render:** `main.js` swaps the `<img>` inside `document.startViewTransition()` with
  Blob-URL revocation; button shows an "Editing…" in-flight state.
- **Server/proxy:** `server/index.js` (Bun) serves the app and injects `GEMINI_API_KEY` into
  upstream Gemini calls — no key in the client bundle (H1), Bun runtime (H6).

### Pass 1 — Real Camera / Upload ✅
- **Capture:** `<camera-capture>` custom element (Shadow DOM) — live camera (`getUserMedia` →
  `<canvas>.toBlob()`, not `ImageCapture`), file upload, drag-and-drop, and a "Use sample" path.
  Permission-denial degrades to upload/sample with a message and no console error.
- **Flow:** the captured/uploaded Blob → `setPhoto` action → `sourceImage`+`activeImage`; the UI
  toggles between the capture surface and the room view; "New photo" returns to capture.

### Pass 2 — Voice Tool Call (central mechanism) ✅
- **Live voice agent:** `<voice-indicator>` toggles a Gemini Live session (native-audio) via
  `actions/voiceSession.js`. The agent sees the photo, and a registered `editImage` function call
  is the bridge: tool call → real Nano-Banana edit → `activeImage` update → new image fed back →
  agent narrates. Transcripts (input + output) mirror into `state.voiceTranscript`.
- **Audio:** mic captured at 16 kHz via an `AudioWorklet` (no `ScriptProcessorNode`); the agent's
  24 kHz PCM is played back gaplessly; barge-in flushes playback.
- **Key handling (H1):** the Live **WebSocket** is reverse-proxied by the Bun server
  (`/api/genai/ws/*`), which injects the key into the upstream `wss://` — the browser never holds it.

### Pass 3 — Edit History + Undo/Redo ✅
- **History:** `actions/history.js` keeps a list + pointer; entry 0 is the original. Each edit (button
  or voice) appends; undo/redo move the pointer; clicking a `<edit-history>` filmstrip thumbnail
  reverts; editing from a past point branches (truncate forward + append).
- **Persistence:** `db/idb.js` (tiny IndexedDB wrapper, no library) stores the session so a reload
  restores the filmstrip + active image; "New photo" clears it.
- **Keyboard:** Cmd/Ctrl+Z undo, Shift+Cmd/Ctrl+Z redo (plus Undo/Redo buttons).

### Pass 4 — Before/After + High-Quality Render ✅
- **Compare:** `<before-after>` element layers the original under the current image and reveals it
  with a draggable, keyboard-accessible divider (role=slider). The Compare toggle animates via a
  View Transition.
- **Quality:** a native Popover-API Settings panel offers Flash (default) vs Pro
  (`gemini-3-pro-image-preview`, up to 4K). The choice applies to button + voice edits; the Pro
  cost/quality tradeoff is surfaced as a hint.

### Pass 5 — Polish ✅
- **Theming:** light/dark via `light-dark()` design tokens + `color-scheme`; a header toggle cycles
  system → light → dark and persists in `localStorage`.
- **Errors:** non-blocking Popover-API toasts (`js/toast.js`) driven by `state.error`.
- **Motion:** a `prefers-reduced-motion` sweep disables View Transitions and decorative animation;
  JS guards skip `startViewTransition`.
- **PWA:** `manifest.webmanifest` + canvas-generated 192/512 icons + a service worker (`sw.js`) that
  precaches the app shell and serves it offline (inference still needs network); `/api/*` is never cached.

### Pass 6 — Reference Items ✅
- **Tray:** `<reference-tray>` ("Your items") — attach up to 4 photos of specific objects, furniture,
  decor, tiles, or wallpaper via a file picker (multi-select) or drag-and-drop; thumbnails with remove,
  a live n/4 count, and per-id Blob-URL revocation. Non-images and over-cap attempts toast.
- **Edits:** attached items ride along with **every** edit — the room image goes first, each reference
  after it, with framing text that scopes their use to instructions that refer to them. A one-tap
  **Add to room** button incorporates everything attached (place furniture/decor, apply materials to
  the right surfaces).
- **Voice:** the live agent is shown each attached item (on session start and the moment one is added)
  and its instructions cover using them — "add the armchair from the reference photo next to the window".
- **Persistence:** references are part of the saved session, so a reload restores the tray;
  "New photo" clears it.

### Pass 7 — Export Controls: Aspect Ratio + Upscale ✅
- **Export dialog:** ↧ Download opens a native `<dialog>` with shape and size options. Defaults —
  **Original / Standard** — download the exact current image instantly, no API call.
- **Generative expand:** picking a new shape (1:1, 4:3, 16:9, 4:5, 9:16) extends the room's scene
  outward to fill the new canvas via `imageConfig.aspectRatio` — nothing is cropped or stretched.
- **Upscale:** 2K / 4K render via the Pro model's `imageSize`. "Original" upscales snap to the
  nearest supported ratio (the model drifts the shape if the config is omitted — live-verified).
- **Keep in history:** optional checkbox appends the render as an undoable, persisted edit;
  Share from the dialog uses the Web Share API with download fallback.

### Pass 8 — Touch the Room: Tap-to-Select ✅
- **Tap anything:** tapping the photo asks `gemini-3.5-flash` what's there (point → label + box +
  best-effort polygon) and draws a marching-ants outline over it; the bar shows
  "Selected: {label} — your next edit changes only this".
- **Targeted edits:** while something is selected, every edit path (button, chip, voice) scopes
  itself to that object — verified surgically (an emerald-velvet sofa recolor left the rest of
  the room pixel-faithful). History entries carry the object label.
- **Voice targeting:** the Live agent's `editImage` tool gained an optional `target` — "make just
  the coffee table walnut" locates, outlines, and edits only the table; tap selections are
  announced to the agent and always win.
- **Model migration:** image models moved to the stable GA IDs (`gemini-3.1-flash-image`,
  `gemini-3-pro-image`), live-verified; masks route to `gemini-3.5-flash` (Gemini 3 image models
  don't support them).

### Pass 9 — Make It Real: Grounded Renders + Real Matches ✅
- **Grounded edits:** Flash edits search Google Web + Image Search mid-render
  (`googleSearch.searchTypes`) and base changes on real, currently-sold products. Default on;
  Settings → "Real products" turns it off. Pro edits skip grounding (Flash-only capability).
- **Real matches rail:** each grounded edit shows the sources it referenced and Google's required
  search-suggestions widget under the photo; persisted with the history entry, survives reloads.
- **Instant drafts:** targeted edits show a ~4 s `gemini-3.1-flash-lite-image` draft in place
  (with a "Draft — refining…" badge) while the full render finishes; drafts never enter history.

### Pass 10 — Walk-Around Scan ✅
- **📷 Show the room:** during a voice session, a scan button streams the live camera to the
  agent at 1 fps (≤768 px JPEG frames) in a 45 s burst — pan around and ask "what would you
  change over here?"; verified with a forced-choice vision test ("that's an orange traffic cone
  right there in the live view").
- **Live model migration:** `gemini-3.1-flash-live-preview` (the documented successor) — the 2.5
  native-audio model ignores realtime video; frames must go through the dedicated `video`
  realtime field (the SDK's `media` maps to legacy `mediaChunks`, which is invisible).
  Transcripts + the editImage tool bridge regression-tested on the new model.

### Pass 11 — Gemini Nano Banana 3 & Gemini 4 Core Upgrade ✅
- **Model modernization:** flagship editing upgraded to `gemini-nano-banana-3` (default) +
  `gemini-nano-banana-2.1` (Fast tier), vision detection to `gemini-4-hydrogen` (`low` thinking),
  voice + walk-around scan to `gemini-4-live` (3× faster first audio + **Proactive Video**), and
  `@google/genai` import map to `3.9.0`.
- **Hard mask-based editing:** tap-to-select builds an EXIF-aligned binary PNG mask
  (`BASE_IMAGE` + `MASK`) on Nano Banana 3 so unmasked room pixels stay pixel-locked (with
  automatic bounding-box fallback above the 2K mask budget).
- **Transparent RGBA cutouts & 14 references:** tap any object → **✂ Cutout PNG** (download
  transparent RGBA PNG) or **＋ Pin item** (add cutout directly to `<reference-tray>`, now
  supporting up to **14** reference items).
- **Direct 2K/4K/8K upscaling & Thinking depth:** Export dialog supports **8K** and panoramic
  ratios (`21:9`, `4:1`, `1:4`); Original-shape upscales use Nano Banana 3 direct `UPSCALE`
  (auto-chaining `1K → 2K → 8K` when needed). Settings adds a **Thinking depth** toggle
  (`Minimal` / `Medium` / `High`) and Google Web + Image Search grounding across both tiers.

### Pass 12 — Architectural Drawings & Decomposed RGBA Layer Studio ✅
- **📐 Studio modal (`<dialog id="studio-dialog">`):** accessible tabbed workspace with ceiling
  height scale calibration (m / ft).
- **CAD Drawings (`SVG_LAYERING`):** generates editable layered vector **2D Floor Plans**,
  **Interior Wall Elevations**, **Reflected Ceiling & Lighting Plans (RCP)**, and **Axonometric
  Cutaways** via Nano Banana 3 + Gemini 4 Hydrogen FF&E/finish specifications.
- **CAD & Print exports:** zero-dep client-side SVG → AutoCAD/Revit **`.dxf`** converter
  (`js/cad/svgToDxf.js`, preserving `<g>` layers, CAD Y-up coordinates, and Meters/Feet/mm units),
  editable **`.svg`**, **`.png`**, and a **Printable Architectural Title-Block Sheet** (PDF via Print).
- **RGBA Layer Decomposition:** splits the room into 4 full-canvas registered PNG layers (empty
  inpainted architectural shell + 3 transparent furniture/casegoods/decor layers) with live
  visibility toggles and composite PNG download.

### Pass 13 — 3D Perception (Metric Depth + 3D Normals) & Blender / Revit / AutoCAD Pack ✅
- **Dense visual perception:** generates pixel-aligned lossless PNG **Monocular Metric Depth** and
  **Camera-Space 3D Surface Normals** via Nano Banana 3, with glass/mirror steering (solid
  architectural plane vs. through-glass depth).
- **Interactive `<room-3d-viewer>`:** 4 real-time modes — **💡 3D G-Buffer Relight** (drag a 3D
  light source across the room), **🧊 3D Orbit** point cloud, **📏 Metric Depth** (cursor distance
  in m/ft), and **🧭 3D Normals**.
- **Blender → Revit & AutoCAD exports:** zero-dep discontinuity-filtered mesh builder
  (`js/cad/perception3d.js`) exports **`.glb` (glTF 2.0)**, **`.obj` + `.mtl`**, **`.ply`** cloud,
  raw depth/normal PNGs, and a self-contained **`build_room_in_blender.py`** script (metric units,
  Principled BSDF PBR material, matched camera, floor/ceiling guides, and `export_for_revit_and_autocad()`
  helpers for `.fbx`, `.dxf`, and Bonsai `.ifc`).

### Pass 14 — Responsive Architectural Workbench, Live Layering Prompt & Agent UI Choreography ✅
- **Mobile-first + Desktop Workbench (`:has()` + `@container`):** preserves the single-column mobile
  experience (`< 960px`) while progressively enhancing large tablets & desktops (`>= 960px`) into a
  full-viewport two-column **Architectural Workbench** — edge-to-edge **Hero Stage** on the left and
  a docked **Studio Inspector** (`Design · Layers · CAD & 3D`) on the right — with `@starting-style` +
  `transition-behavior: allow-discrete` top-layer animations, consistent inline SVG iconography, and
  dark-mode calibrated `--on-accent` contrast tokens.
- **Desktop Layering Prompt & 3D Exploded Layer Stack:** wide screens automatically ask whether to
  split the loaded room into 4 editable RGBA PNG layers via Nano Banana 3. Once split, toggle or
  **Solo** layers live on the main Hero Stage in **Live Composite** or interactive **CSS 3D Isometric
  Exploded Stack** view, and download individual PNGs, visible composite PNG, or a full **Layered Pack
  (PNGs + `layers-manifest.json`)**.
- **Live Agent UI Choreography & Studio Voice Tools:** Gemini 4 Live gains `decomposeLayers`,
  `generateDrawing`, `generate3dModel`, and `extractCutout` tools alongside `editImage`. Active voice
  and UI operations animate the stage with a hairline scan sweep, floating Agent Action HUD, 5-bar
  live voice waveform, and docked CAD/3D card focus highlights (respecting `prefers-reduced-motion`).

### Pass 15 — Binary Media Offload Proxy (Layering/8K 500 Fix) & End-to-End Error Logging ✅
- **Proxy optimization & `/api/media/:id` offload (`server/proxyUtils.js`, `server/index.js`, `js/apiClient.js`):**
  strips unused `thoughtSignature` blobs (~48–84 MB per 4-layer call) and `thought: true` draft images,
  offloads large binary PNG/JPEG payloads into a bounded TTL store served with HTTP `Range` (`206 Partial Content`)
  and strict CSP/sandbox headers, shrinking 73–110 MB `/api/genai/*` JSON envelopes to ~1–2 KB so
  4-layer RGBA decomposition and 8K upscales never hit cloud ingress response caps.
- **End-to-end error logging (`js/logger.js`, `POST /api/client-log`):** structured backend proxy logs
  with correlation `x-request-id`, timing, byte/offload telemetry, secret redaction, and clean JSON
  `502` handling on upstream timeouts; frontend captures `window.error`, `unhandledrejection`, and
  action/Studio/Voice errors, formats opaque API JSON errors cleanly for toasts, and forwards sanitized
  diagnostics to backend logs via rate-limited, same-origin `POST /api/client-log`.

### Pass 16 — Pixel-Locked Layer Alignment & Optical Auto-Registration ✅
- **Exact aspect preservation & physical Z-order (`js/apiClient.js`):** omits forced `aspectRatio`
  snapping on `decomposeRoomLayers` so Nano Banana 3 preserves arbitrary input aspect ratios natively,
  defaults decomposition to `high` thinking with explicit transparent-margin anchoring, and orders
  layers back-to-front (`Shell → Rugs/Wall Art → Seating → Foreground Tables/Lighting/Decor`).
- **Zero-dep optical auto-registration (`js/cad/layerAlign.js`):** deterministic coarse-to-fine
  `(scale, dx, dy)` matcher with exterior boundary halo guard snaps any drifted/enlarged foreground
  RGBA layer back onto the ground-truth source photo (`< 20ms/layer`, macrotask-yielded, untouched
  when already aligned). Verified live on Replit (`14.17% → 0.11%` odd-ratio mismatch, `0px` drift
  across all 4 layers on both geometric and photorealistic wainscoting calibration rooms).

**All sixteen passes complete.** The app: capture/upload a room → talk to a Gemini 4 Live AI with
Proactive Video and full Studio tools → tap any object for pixel-locked hard-masked edits or
transparent RGBA cutouts → split the room into 4 interactive RGBA layers (live composite + 3D
exploded stack + layered pack export) → attach up to 14 reference photos → review persisted history
(undo/redo/branch) → compare before/after → upscale up to 8K → draft AutoCAD/Revit `.dxf` + layered
`.svg` drawings, inspect interactive 3D relighting/orbit, and export `.glb`/`.obj`/Blender → Revit/CAD kits.

### Known manual-verification items
Real camera capture, live mic/speaker audio, reduced-motion under OS emulation, and Lighthouse
(a11y ≥95 / 4G first paint) are code-verified here and flagged for a hands-on device/Lighthouse pass.

**Verified against the live Gemini API (2026-07-10):** reference-item edit fidelity (an attached
armchair photo was reproduced faithfully in the room by "Add to room") and the voice tool-call
bridge with attachments (a real Live session saw the reference, tool-called `editImage`, and
narrated the applied edit). Details in `docs/passes/PASS_6.md` §5.
