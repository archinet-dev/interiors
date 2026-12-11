# Pass 11 — Gemini Nano Banana 3 & Gemini 4 Core Upgrade

**Goal:** Upgrade every AI touchpoint in Space Makeover Visualizer to the December 2026 Gemini generation (`gemini-nano-banana-3`, `gemini-nano-banana-2.1`, `gemini-4-live`, `gemini-4-hydrogen`, `@google/genai@3.9.0`) and unlock Nano Banana 3's core image-editing breakthroughs: pixel-locked hard binary-PNG masks, transparent RGBA object cutouts, configurable thinking depth, 14 reference images, panoramic aspect ratios, and direct 2K/4K/8K upsampling.

## 1. Live Pre-Code API Verification (2026-12-11)

All model IDs and wire payloads were probed live against `v1beta` before editing code (constraint H5):
- `gemini-nano-banana-3` edit + `googleSearch` (`webSearch` + `imageSearch`) + `thinkingConfig` (`minimal`/`medium`/`high`) → **200 OK**
- `gemini-nano-banana-3` direct upscale (`imageConfig: { task: "UPSCALE", imageSize }`, image-only input, omit `aspectRatio`) → **200 OK**
- `gemini-nano-banana-3` native RGBA alpha (`imageConfig: { background: "transparent" }`) → **200 OK (`image/png`)**
- `gemini-nano-banana-3` hard binary-PNG mask (`Part.imageMetadata.referenceType: "BASE_IMAGE" | "MASK"`) → **200 OK**
- `gemini-nano-banana-2.1` fast edit → **200 OK**
- `gemini-4-hydrogen` vision locate → requires `thinkingLevel: "low"` (`"minimal"` returns HTTP 400); verified **200 OK** with `"low"`
- `gemini-4-live` WebSocket handshake with `proactivity: { proactiveVideo: true }` → `setupComplete`

## 2. Acceptance Criteria

- [x] Settings popover exposes **Nano Banana 3** (default) vs **Nano Banana 2.1 (Fast)**, **Thinking depth** (`Minimal` / `Medium` / `High`), and **Google Search grounding** (works on both NB3 & NB2.1).
- [x] Tap-to-select uses `gemini-4-hydrogen` (`thinkingLevel: "low"`), and targeted edits on Nano Banana 3 generate an EXIF-aligned binary white-on-black PNG mask (`BASE_IMAGE` + `MASK`) for pixel-locked edits (with automatic bbox prompt fallback above the 2K mask patch budget).
- [x] Selection bar offers **✂ Cutout PNG** (downloads transparent RGBA PNG) and **＋ Pin item** (extracts transparent RGBA cutout straight into `<reference-tray>`).
- [x] Reference tray (`<reference-tray>`) raises `MAX_REFERENCES` from `4` → `14`.
- [x] Export dialog adds **8K** resolution and panoramic shapes (**21:9**, **4:1**, **1:4**); Original-shape 2K/4K/8K routes through Nano Banana 3 direct `UPSCALE` (auto-chaining `1K → 2K → 8K` for <2K inputs).
- [x] Voice agent upgrades to `gemini-4-live` with `proactivity: { proactiveVideo: true }`.
- [x] Bun proxy (`server/index.js`) sets `idleTimeout: 255` for long 8K/SVG/layer requests; import map upgrades to `@google/genai@3.9.0`.

## 3. Risk Register

| Risk | Mitigation | Outcome |
|------|------------|---------|
| R1: `gemini-4-hydrogen` rejects `thinkingLevel: "minimal"` | Live-probed before coding; set `thinkingLevel: "low"` | 200 OK in ~2s |
| R2: 8K direct upscale fails on <2K inputs (`400 INVALID_ARGUMENT`) | Inspect bitmap dimensions in `upscaleImage()`; auto-chain `2K → 8K` | Handled transparently |
| R3: Bun default 10s `idleTimeout` drops long 8K/SVG/layer calls | Set `idleTimeout: 255` on `Bun.serve()` | Verified live |

## 4. File Manifest

| File | Change | Why |
|------|--------|-----|
| `server/index.js` | modified | Raise `idleTimeout` to `255` s for long NB3 renders |
| `index.html` | modified | `@google/genai@3.9.0`, Settings (NB3/NB2.1/Thinking), Export (8K + panoramic), selection cutout buttons |
| `js/state.js` | modified | Default `editingModel: "nano3"`, flat keys `thinkingLevel`, `cutoutBusy` |
| `js/apiClient.js` | modified | `MODELS` upgrade, `buildHardMaskPair()`, hard-mask `editImage()`, `upscaleImage()`, `extractObjectCutout()`, `gemini-4-hydrogen` `locateObject()` |
| `js/actions/editImage.js` | modified | Pass polygon + `thinkingLevel` + `resolveEditModel` |
| `js/actions/exportImage.js` | modified | Direct `UPSCALE` path for 2K/4K/8K + panoramic expand |
| `js/actions/references.js` | modified | `MAX_REFERENCES = 14` |
| `js/actions/select.js` | modified | `cutoutSelection()` for transparent RGBA download / pin |
| `js/actions/voiceSession.js` | modified | `gemini-4-live` + `proactivity: { proactiveVideo: true }` |
| `js/settings.js` | modified | Wire `edit-model` & `thinking-level` radios |
| `js/export.js` | modified | `closedby="any"` Safari light-dismiss fallback & `returnValue` reset |
| `js/main.js` | modified | Wire cutout buttons + thinking/model hint |
| `styles.css` | modified | Modal scroll containment (`dialog:modal`, `dialog::backdrop`), cutout button styles |
