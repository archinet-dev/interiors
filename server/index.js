// server/index.js — Bun static server + transparent Gemini proxy + media offload + client log sink.
//
// WHY THIS EXISTS (constraints H1 + H6):
//  - H1: the API key must never live in the client bundle. The browser talks only to THIS
//    server, same-origin, at /api/genai/*. The key is read from the environment and injected
//    into the upstream request — never sent to, or stored in, anything the browser downloads.
//  - H6: all server-side code runs under Bun, not Node. This uses Bun.serve() and Bun.file()
//    (no node:http, no Express/Vite, no dotenv). The only node:* import is node:path, which
//    Bun fully supports.
//
// Pass 15 (2026-12-11):
//  - Strips unused `thoughtSignature` & `thought: true` inline image blobs when `x-smv-optimize: 1`
//    is set, and offloads large binary media to `/api/media/:id` (with HTTP Range 206 support) so
//    multi-layer RGBA decomposition & 8K direct upscales never exceed Replit Autoscale / Cloud Run's
//    32 MiB HTTP response limit.
//  - Structured request/error logging with correlation `x-request-id` + sanitized `POST /api/client-log`.
//
// Bun auto-loads .env (git-ignored) — no dependency needed. No build step (H2).
// Run with:  bun run start    (or directly:  bun server/index.js ;  bun --watch for reload)

import { join, normalize, sep } from "node:path"; // supported under Bun's Node-compat layer
import {
  isAllowedOrigin,
  MediaStore,
  optimizeGeminiResponse,
  parseRangeHeader,
  redactSecrets,
  sanitizeClientLog,
  SlidingRateLimiter,
} from "./proxyUtils.js";

// Project root is the parent of /server/. Static client files are served from here.
const ROOT = normalize(join(import.meta.dir, ".."));
const PORT = Number(process.env.PORT) || 5173;
const GEMINI_ORIGIN = "https://generativelanguage.googleapis.com";
const GEMINI_WS_ORIGIN = "wss://generativelanguage.googleapis.com";
const UPSTREAM_TIMEOUT_MS = 245_000; // safely inside Bun's 255s idleTimeout
const CLIENT_LOG_MAX_BYTES = 16_384;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Bun populated this from .env automatically. Server-side ONLY — never the VITE_-prefixed copy.
const KEY = process.env.GEMINI_API_KEY;
if (!KEY) {
  console.error("FATAL: GEMINI_API_KEY is not set. Add it to .env (git-ignored) and retry.");
  process.exit(1);
}

// Never serve server code, env files, or git internals to the browser (defense-in-depth, H1/H6).
const BLOCKED = /^\/(server\/|\.env|\.git\/)/;

// Bounded ephemeral store for offloaded binary images (max 32 items / 256 MB, 5-min TTL).
const mediaStore = new MediaStore({ maxEntries: 32, maxBytes: 256 * 1024 * 1024, ttlMs: 5 * 60_000 });
setInterval(() => mediaStore.purgeExpired(), 60_000).unref();

const clientLogLimiter = new SlidingRateLimiter({ maxRequests: 30, windowMs: 60_000 });
const globalLogLimiter = new SlidingRateLimiter({ maxRequests: 120, windowMs: 60_000, maxKeys: 1 });

function clientIp(req, srv) {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    // Prefer the rightmost proxy-appended IP rather than the client-spoofable leftmost entry.
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return srv?.requestIP?.(req)?.address || "unknown";
}

// Stream-read a request body with a hard byte cap (prevents chunked transfer OOM DoS).
async function readBoundedBytes(req, maxBytes) {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function fmtKB(bytes) {
  return `${Math.round(bytes / 1024)}KB`;
}

process.on("unhandledRejection", (reason) => {
  console.error("[server:unhandledRejection]", redactSecrets(reason?.stack || String(reason), KEY));
});
process.on("uncaughtException", (err) => {
  console.error("[server:uncaughtException]", redactSecrets(err?.stack || String(err), KEY));
});

const server = Bun.serve({
  port: PORT,
  hostname: "0.0.0.0",
  // Pass 11: Nano Banana 3 8K upscales, SVG layering, and multi-layer decomposition can take
  // 60–240s upstream. Bun defaults to a 10s idleTimeout, which would drop the connection early.
  idleTimeout: 255,
  async fetch(req, srv) {
    const reqId = crypto.randomUUID().slice(0, 8);
    const url = new URL(req.url);
    // decodeURIComponent throws on malformed percent-encoding (e.g. a bare "%"). Guard it so a
    // bad URL returns 400 instead of bubbling out of fetch() and crashing the request handler.
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad request", { status: 400, headers: { "x-request-id": reqId } });
    }

    // 0a) CLIENT ERROR/WARNING LOG SINK — lets the browser report client-side errors to server logs.
    if (path === "/api/client-log") {
      if (req.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { "x-request-id": reqId } });
      }
      // Require application/json and reject cross-origin spoofing attempts.
      const ct = (req.headers.get("content-type") || "").toLowerCase();
      if (!ct.startsWith("application/json")) {
        return new Response("Unsupported media type", { status: 415, headers: { "x-request-id": reqId } });
      }
      const origin = req.headers.get("origin");
      const fetchSite = req.headers.get("sec-fetch-site");
      const fwdProto = req.headers.get("x-forwarded-proto") || "";
      if (
        !isAllowedOrigin(origin, url, fwdProto) ||
        (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")
      ) {
        return new Response("Forbidden", { status: 403, headers: { "x-request-id": reqId } });
      }
      const ip = clientIp(req, srv);
      if (!globalLogLimiter.allow("global") || !clientLogLimiter.allow(ip)) {
        return new Response("Too many log requests", { status: 429, headers: { "x-request-id": reqId } });
      }
      const declaredLen = Number(req.headers.get("content-length") || 0);
      if (declaredLen > CLIENT_LOG_MAX_BYTES) {
        return new Response("Payload too large", { status: 413, headers: { "x-request-id": reqId } });
      }
      let rawBuf;
      try {
        rawBuf = await readBoundedBytes(req, CLIENT_LOG_MAX_BYTES);
      } catch {
        return new Response("Bad request", { status: 400, headers: { "x-request-id": reqId } });
      }
      if (!rawBuf) {
        return new Response("Payload too large", { status: 413, headers: { "x-request-id": reqId } });
      }
      let parsed;
      try {
        parsed = JSON.parse(new TextDecoder().decode(rawBuf));
      } catch {
        return new Response("Invalid JSON", { status: 400, headers: { "x-request-id": reqId } });
      }
      const clean = sanitizeClientLog(parsed);
      if (!clean) {
        return new Response("Invalid payload", { status: 400, headers: { "x-request-id": reqId } });
      }
      const tag = clean.level === "error" ? "[client-error]" : clean.level === "warn" ? "[client-warn]" : "[client-info]";
      const logLine = JSON.stringify({
        ts: new Date().toISOString(),
        reqId,
        sessionId: clean.sessionId,
        context: clean.context,
        status: clean.status,
        proxyReqId: clean.requestId || undefined,
        message: clean.message,
        meta: clean.meta,
        stack: clean.stack || undefined,
      });
      if (clean.level === "error") console.error(tag, logLine);
      else if (clean.level === "warn") console.warn(tag, logLine);
      else console.log(tag, logLine);
      return new Response(null, { status: 204, headers: { "x-request-id": reqId } });
    }

    // 0b) EPHEMERAL BINARY MEDIA OFFLOAD — serves offloaded PNG/JPEG layers & 8K upscales as raw
    //     binary with HTTP Range (206 Partial Content) support so every response stays well under
    //     cloud ingress limits and avoids base64 decoding on the browser's main thread.
    if (path.startsWith("/api/media/")) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405, headers: { "x-request-id": reqId } });
      }
      const id = path.slice("/api/media/".length);
      if (!UUID_RE.test(id)) {
        return new Response("Invalid media id", { status: 400, headers: { "x-request-id": reqId } });
      }
      const entry = mediaStore.get(id);
      if (!entry) {
        return new Response("Media expired or not found", { status: 404, headers: { "x-request-id": reqId } });
      }
      const total = entry.bytes.byteLength;
      const baseHeaders = {
        "content-type": entry.mimeType,
        "accept-ranges": "bytes",
        "cache-control": "private, max-age=300",
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
        "x-request-id": reqId,
      };
      if (req.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { ...baseHeaders, "content-length": String(total) },
        });
      }
      const rangeHeader = req.headers.get("range");
      if (rangeHeader) {
        const range = parseRangeHeader(rangeHeader, total);
        if (!range) {
          return new Response("Range not satisfiable", {
            status: 416,
            headers: { "content-range": `bytes */${total}`, "x-request-id": reqId },
          });
        }
        const slice = entry.bytes.subarray(range.start, range.end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            ...baseHeaders,
            "content-range": `bytes ${range.start}-${range.end}/${total}`,
            "content-length": String(slice.byteLength),
          },
        });
      }
      return new Response(entry.bytes, {
        status: 200,
        headers: { ...baseHeaders, "content-length": String(total) },
      });
    }

    // 0c) LIVE WEBSOCKET PROXY — the SDK opens ws://<origin>/api/genai/ws/...BidiGenerateContent
    //     ?key=<placeholder>. Upgrade it, then pipe to the upstream wss with the REAL key injected.
    //     The browser never holds the key (H1); the key lives only in this Bun process.
    if (path.startsWith("/api/genai/ws/")) {
      const upstreamPath = path.slice("/api/genai".length); // /ws/google.ai.generativelanguage...
      // Preserve any client query params, drop the placeholder key, and set the real key.
      const params = new URLSearchParams(url.search);
      params.delete("key");
      params.set("key", KEY);
      const upstreamUrl = `${GEMINI_WS_ORIGIN}${upstreamPath}?${params}`;
      if (srv.upgrade(req, { data: { upstreamUrl, wsId: reqId } })) return; // success → undefined
      console.error(`[ws:${reqId}] WebSocket upgrade failed for ${upstreamPath}`);
      return new Response("WebSocket upgrade failed", { status: 426, headers: { "x-request-id": reqId } });
    }

    // 1) REST PROXY — forward /api/genai/* to Gemini with the key injected.
    if (path.startsWith("/api/genai/")) {
      const t0 = Date.now();
      const upstreamPath = path.slice("/api/genai".length);
      // Preserve client query params but drop any client-supplied key (we set it server-side).
      const params = new URLSearchParams(url.search);
      params.delete("key");
      const search = params.toString() ? `?${params}` : "";
      let reqBody;
      try {
        reqBody = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      } catch (err) {
        console.warn(`[proxy:client-abort] reqId=${reqId} ${req.method} ${upstreamPath} err=${err?.message || err}`);
        return new Response("Request body aborted", { status: 400, headers: { "x-request-id": reqId } });
      }
      const reqBytes = reqBody ? reqBody.byteLength : 0;

      let upstream;
      let buf;
      try {
        upstream = await fetch(GEMINI_ORIGIN + upstreamPath + search, {
          method: req.method,
          headers: {
            "content-type": req.headers.get("content-type") || "application/json",
            "x-goog-api-key": KEY, // injected here — the browser never sees it
          },
          body: reqBody,
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        // Read upstream body inside try/catch so mid-stream timeouts/resets produce structured 502 + reqId.
        buf = await upstream.arrayBuffer();
      } catch (err) {
        const elapsedMs = Date.now() - t0;
        const msg = redactSecrets(err?.message || String(err), KEY);
        console.error(
          `[proxy:error] reqId=${reqId} ${req.method} ${upstreamPath} req=${fmtKB(reqBytes)} elapsed=${elapsedMs}ms err=${msg}`
        );
        return new Response(
          JSON.stringify({
            error: {
              code: 502,
              status: "BAD_GATEWAY",
              message: `Upstream Gemini request failed after ${Math.round(elapsedMs / 1000)}s: ${msg}`,
              requestId: reqId,
            },
          }),
          {
            status: 502,
            headers: { "content-type": "application/json", "x-request-id": reqId },
          }
        );
      }

      const ct = upstream.headers.get("content-type") || "application/json";
      const elapsedMs = Date.now() - t0;

      if (upstream.status >= 400) {
        const snippet = redactSecrets(new TextDecoder().decode(buf).slice(0, 1000), KEY).replace(/\s+/g, " ");
        console.error(
          `[proxy:upstream-error] reqId=${reqId} ${req.method} ${upstreamPath} -> ${upstream.status} req=${fmtKB(reqBytes)} res=${fmtKB(buf.byteLength)} elapsed=${elapsedMs}ms body=${snippet}`
        );
        return new Response(buf, {
          status: upstream.status,
          headers: { "content-type": ct, "x-request-id": reqId },
        });
      }

      if (ct.includes("application/json")) {
        const wantOffload = req.headers.get("x-smv-optimize") === "1";
        const rawText = new TextDecoder().decode(buf);
        // Always strip unused thoughtSignature & thought:true image blobs (even for stale cached
        // clients without x-smv-optimize) so multi-layer responses never bloat to 80-110 MB;
        // additionally offload large binary blobs to /api/media/:id when the client opts in.
        const opt = optimizeGeminiResponse(rawText, wantOffload ? mediaStore : null);
        const outBytes = Buffer.byteLength(opt.json, "utf8");
        console.log(
          `[proxy] reqId=${reqId} ${req.method} ${upstreamPath} -> ${upstream.status} req=${fmtKB(reqBytes)} raw=${fmtKB(buf.byteLength)} out=${fmtKB(outBytes)} strippedSig=${fmtKB(opt.strippedSigBytes)} offloaded=${opt.offloadedCount}(${fmtKB(opt.offloadedBytes)}) opt=${wantOffload ? 1 : 0} ${elapsedMs}ms`
        );
        return new Response(opt.json, {
          status: upstream.status,
          headers: { "content-type": ct, "x-request-id": reqId },
        });
      }

      console.log(
        `[proxy] reqId=${reqId} ${req.method} ${upstreamPath} -> ${upstream.status} req=${fmtKB(reqBytes)} res=${fmtKB(buf.byteLength)} ${elapsedMs}ms`
      );
      return new Response(buf, {
        status: upstream.status,
        headers: { "content-type": ct, "x-request-id": reqId },
      });
    }

    // 2) STATIC — Bun.file() sets Content-Type from the extension (text/javascript for .js,
    //    so ES-module imports load correctly). Bun.file is lazy, so guard with exists().
    if (path === "/") path = "/index.html";
    // Resolve to an absolute path and NORMALIZE FIRST. Normalizing before any security check
    // collapses URL-encoded traversal (e.g. /foo/%2e%2e/.env -> ROOT/.env), so a decoded "../"
    // can't slip past BLOCKED and then escape upward after the fact.
    const filePath = normalize(join(ROOT, path));
    // Separator-aware containment: require an exact ROOT match or ROOT + path separator, so a
    // sibling dir sharing ROOT's name prefix (e.g. ROOT=/app vs /app2) cannot be served.
    if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
      return new Response("Forbidden", { status: 403 }); // traversal / escaped root
    }
    // Run the blocklist on the NORMALIZED path relative to ROOT, so encoded traversal that
    // resolves into /server, /.env*, or /.git is caught here (not on the pre-normalized path).
    const rel = filePath.slice(ROOT.length) || "/";
    if (BLOCKED.test(rel)) return new Response("Not found", { status: 404 });
    const file = Bun.file(filePath);
    if (await file.exists()) {
      const headers = {};
      // Ensure browsers and service workers always check for fresh deploys on shell files.
      if (rel === "/sw.js" || /\.(html|js|css|webmanifest)$/i.test(rel)) {
        headers["cache-control"] = "no-cache, must-revalidate";
      }
      return new Response(file, { headers });
    }
    return new Response(`Not found: ${path}`, {
      status: 404,
      headers: { "content-type": "text/plain;charset=utf-8" },
    });
  },
  // Surface the full error to the user (per project rule) instead of a blank 500.
  error(err) {
    const reqId = crypto.randomUUID().slice(0, 8);
    console.error(`[server:error] reqId=${reqId}`, redactSecrets(err?.stack || String(err), KEY));
    return new Response(`Server error (${reqId}): ${redactSecrets(err?.message || String(err), KEY)}`, {
      status: 500,
      headers: { "content-type": "text/plain;charset=utf-8", "x-request-id": reqId },
    });
  },

  // Live WebSocket reverse-proxy handlers. Each client connection opens one upstream WS to
  // Gemini (with the real key) and pipes frames both ways, buffering client frames until the
  // upstream handshake completes. Text-as-text, binary-as-binary (R2).
  websocket: {
    open(ws) {
      const wsId = ws.data.wsId || "ws";
      const queue = [];
      ws.data.queue = queue;
      const up = new WebSocket(ws.data.upstreamUrl); // Bun's global client WebSocket
      up.binaryType = "arraybuffer";
      ws.data.up = up;

      up.onopen = () => {
        try {
          for (const m of queue) up.send(m);
        } catch (err) {
          console.error(`[ws:${wsId}] flush error:`, redactSecrets(err?.message || String(err), KEY));
        }
        queue.length = 0;
      };
      up.onmessage = (e) => {
        try { ws.send(e.data); } catch {}
      };
      up.onerror = (ev) => {
        console.error(`[ws:${wsId}] upstream error:`, redactSecrets(ev?.message || "WebSocket error", KEY));
        queue.length = 0; // never sent — free buffered frames
        try { ws.close(1011, "upstream error"); } catch {}
      };
      up.onclose = (e) => {
        const safeReason = redactSecrets(e.reason || "", KEY);
        console.log(`[ws:${wsId}] upstream closed code=${e.code} reason=${safeReason}`);
        try { ws.close(e.code && e.code >= 1000 ? e.code : 1000, safeReason.slice(0, 120)); } catch {}
      };
      console.log(`[ws:${wsId}] client connected → opening upstream Live session`);
    },
    message(ws, msg) {
      const up = ws.data.up;
      if (up && up.readyState === WebSocket.OPEN) {
        try { up.send(msg); } catch {}
      } else {
        ws.data.queue.push(msg); // buffer until upstream open
      }
    },
    close(ws, code, reason) {
      const wsId = ws.data.wsId || "ws";
      try { ws.data.up?.close(); } catch {} // propagate close upstream
      console.log(`[ws:${wsId}] client disconnected code=${code} reason=${reason || ""}`);
    },
  },
});

console.log(`Space Makeover Visualizer → ${server.url}`);
console.log(`Proxy: /api/genai/* → ${GEMINI_ORIGIN} (key injected server-side, media offload + client logging active)`);
