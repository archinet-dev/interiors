# Pass 16 — Pixel-Locked Layer Alignment & Optical Auto-Registration

**Status:** Complete ✅ (verified 2026-12-11 live on `https://outlouddesign.replit.app/` with `smv-shell-v18`, 21/21 unit tests passing, 0 console errors).

## 1. Quantitative Root-Cause Findings (Before vs. After on Live Replit)

Created three known-coordinate calibration rooms (`calib-16x9.png` `1600×900`, `calib-odd-143.png` `1500×1050`, and photorealistic `4:3` wainscoting room `calib_photo_room.jpg` `1152×864`) and measured exact pixel registration `(dx, dy)`, composite mean RGB error, and mismatched pixel percentage (`|diff| > 25`) inside the browser `<canvas>`:

| Test Image | Before (v17) | After (v18 — Pass 16) | Improvement |
|---|---|---|---|
| **Exact `16:9` geometric room** (`1600×900`) | `0px, 0px` all layers (`0.12%` mismatch, `1.31` mean RGB; sofa legs clipped behind rug) | Preserved `0px` lock + physical Z-order fixes sofa legs over rug | Z-order fixed |
| **Odd aspect ratio `1.43:1` room** (`1500×1050`) | Snapped to `3:2` (`2496×1664`) → **`14.17%` mismatch**, `18.22` mean RGB, Layer 0 `-44px`, Layer 1 sofa blown up & shifted **`+56px, +162px`** | Native aspect preserved (`2422×1696`, `1.4281`) → **`0.11%` mismatch**, `1.23` mean RGB, **`0px, 0px` on all 4 layers** | **129× fewer mismatched pixels** |
| **Photorealistic `4:3` wainscoting room** (`1152×864`) | **`14.67%` mismatch**, `13.61` mean RGB, Layer 1 sofa enlarged ~1.35× & shifted **`+64px, -23px`** (`errAt0 = 56.8`, crashing into lamp & plant) | **`0px, 0px` on all 4 layers**, sofa `errAt0` dropped **`56.8 → 13.9`**, `9.02` mean RGB (only soft cast-shadow brightness differences) | **4.1× lower sofa error, 0px geometric drift** |

## 2. Solution Implemented

1. **Exact Input Aspect Preservation & High-Thinking Physical Z-Order ([js/apiClient.js](file:///Volumes/twoedge/Dev/interiors/js/apiClient.js)):**
   - Omitted forced `aspectRatio: nearestSupportedRatio(w, h)` from `decomposeRoomLayers` `imageConfig` so Nano Banana 3 natively matches the input image's exact pixel aspect ratio (`1.4286 → 1.4281`).
   - Upgraded layer decomposition to `thinkingLevel: "high"` (matching Google's NB3 spatial-registration guidance) with explicit transparent-margin anchoring (`"NEVER zoom in on, upscale, enlarge, crop, or re-center"`).
   - Fixed physical back-to-front Z-order: `0. Architectural Shell → 1. Rugs, Wall Art & Shelving → 2. Primary Seating & Large Furniture → 3. Tables, Lighting, Plants & Decor`.
2. **Zero-Dep Optical Layer Auto-Registration Safety Net ([js/cad/layerAlign.js](file:///Volumes/twoedge/Dev/interiors/js/cad/layerAlign.js)):**
   - Runs a fast coarse-to-fine `(scale, dx, dy)` search (`< 20ms/layer`, yielding a macrotask between layers to honor the `< 50ms` main-thread budget) against the ground-truth source photo on a longest-side-200px analysis grid.
   - Uses an exterior 3px boundary halo penalty to prevent shrinking solid-color objects into their own interiors, bails out cleanly on empty or full-opaque layers (`> 88%` opaque), leaves already-aligned layers untouched (zero resampling loss), and decodes/closes `ImageBitmap`s sequentially to minimize GPU RAM.
   - Covered by 6 unit tests in [tests/layerAlign.test.js](file:///Volumes/twoedge/Dev/interiors/tests/layerAlign.test.js) and precached in [sw.js](file:///Volumes/twoedge/Dev/interiors/sw.js) (`smv-shell-v18`).
