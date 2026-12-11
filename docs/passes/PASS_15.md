# Pass 15 — Layering HTTP 500 Root-Cause Fix (Binary Media Offload + Signature Stripping) & End-to-End Error Logging

**Status:** Complete ✅ (verified 2026-12-11 locally and live on `https://outlouddesign.replit.app`).

## 1. Root Cause of the Layering HTTP 500

Investigation of Replit deployment logs, live Playwright reproduction against `https://outlouddesign.replit.app/`, and direct Nano Banana 3 response probing proved:
- `gemini-nano-banana-3` attaches massive opaque `thoughtSignature` blobs (~15–21 MB each) to generated image parts. On 4-layer RGBA decomposition (`imageSize: "2K"`), the 4 images (~18–26 MB) + 4 `thoughtSignature` blobs (~48–84 MB) produced **73–110 MB** JSON responses.
- Bun logged `-> 200 (108286889b)` and `-> 200 (109994297b)`, but Replit Autoscale / Cloud Run's reverse proxy rejects buffered HTTP/1.1 responses over **32 MiB**, returning an empty `500 text/html` (`content-length: 0`) to the browser.

## 2. Solution Implemented

1. **Server-Side Response Optimization & Binary Media Offload ([server/proxyUtils.js](file:///Volumes/twoedge/Dev/interiors/server/proxyUtils.js), [server/index.js](file:///Volumes/twoedge/Dev/interiors/server/index.js)):**
   - When the client sets `x-smv-optimize: 1` (sent automatically by [js/apiClient.js](file:///Volumes/twoedge/Dev/interiors/js/apiClient.js)), the Bun proxy strips unused `thoughtSignature` / `thought_signature` fields and `thought: true` inline image blobs.
   - Oversized `inlineData` payloads (`> 2 MB` per part or `> 6 MB` total) are decoded once on the server into zero-copy `Buffer` bytes, stored in a bounded TTL `MediaStore` (max 32 items / 256 MB, 5-min TTL, `.unref()`'d 60s purge sweep), and replaced with `__SMV_MEDIA__:<uuid>` sentinels — shrinking a **73–110 MB** `/api/genai/*` JSON response down to **~1–2 KB**.
   - `GET/HEAD /api/media/:id` serves raw binary blobs with HTTP `Range` (`206 Partial Content`), MIME allowlisting, and sandbox security headers (`Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`).
   - [js/apiClient.js](file:///Volumes/twoedge/Dev/interiors/js/apiClient.js) resolves offloaded parts in parallel in 16 MB `Range` slices (1 round-trip for every file `<= 16 MB`, seamless chunked download for giant 8K PNGs) with strict `Content-Range` contiguity & completion validation, eliminating main-thread `atob()` freezes.

2. **Robust End-to-End Frontend ↔ Backend Error Logging ([js/logger.js](file:///Volumes/twoedge/Dev/interiors/js/logger.js), [server/index.js](file:///Volumes/twoedge/Dev/interiors/server/index.js)):**
   - Every proxy request gets a correlation `x-request-id` (`reqId`), timing, request/response/stripped/offloaded byte stats, and sanitized upstream error bodies on status `>= 400` or upstream timeout/network failure (returning structured JSON `502` inside `try/catch` including `upstream.arrayBuffer()`).
   - `POST /api/client-log` validates `application/json` + same-origin `Origin`/`Sec-Fetch-Site`, enforces a streaming 16 KB body cap (`readBoundedBytes`), per-IP + global sliding-window rate limits, and CRLF/control-char sanitization before emitting structured `[client-error]` / `[client-warn]` JSON logs.
   - [js/logger.js](file:///Volumes/twoedge/Dev/interiors/js/logger.js) installs global `window.error` and `unhandledrejection` handlers, extracts `status`/`requestId`/`stack` + safe app state metadata (never secrets or images), rate-limits/deduplicates bursts, forwards via `fetch(..., { keepalive: true })` / `sendBeacon`, and formats opaque `@google/genai` `ApiError` JSON strings into readable toast messages via `formatUserError()`.
   - Wired across `js/main.js`, `js/actions/*`, `js/studio.js`, `js/toast.js`, `js/pwa.js`, and precached in `sw.js` (`smv-shell-v15`).

## 3. Verification

- **Unit tests (`tests/server.test.js` + `tests/cad.test.js`):** `15/15` passing (`100` assertions).
- **Local Playwright E2E:** Restored saved photo from IndexedDB → live Nano Banana 3 4-layer decomposition (`raw=72827KB → out=1KB`, `strippedSig=48256KB`, `offloaded=4(18427KB)` in `52s`) → 3D Exploded plane solo → synthetic `unhandledrejection` forwarded to `POST /api/client-log` (`204`) and recorded in server logs.
- **QA Security & Reliability Review:** All 12 P0/P1/P2 findings resolved prior to deploy.
- **Live Replit Verification:** Verified live on `https://outlouddesign.replit.app/` with `smv-shell-v15`, saved-photo 4-layer decomposition succeeding with `200`/`206` responses and `0` console errors.

## 4. File Manifest

- **Added:** `server/proxyUtils.js`, `js/logger.js`, `tests/server.test.js`, `docs/passes/PASS_15.md`.
- **Modified:** `server/index.js`, `js/apiClient.js`, `js/main.js`, `js/studio.js`, `js/toast.js`, `js/pwa.js`, `js/actions/studio.js`, `js/actions/editImage.js`, `js/actions/select.js`, `js/actions/exportImage.js`, `js/actions/voiceSession.js`, `js/actions/history.js`, `sw.js` (`smv-shell-v15`), `PLAN.md`, `README.md`, `AGENTS.md`, `CLAUDE.md`, `docs/decisions.md`.
