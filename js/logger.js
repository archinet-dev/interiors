// js/logger.js — structured client-side error/warning logger + backend log forwarder (Pass 15).
//
// Captures uncaught errors, unhandled promise rejections, and explicit catch-block failures across
// the app, logs them cleanly to DevTools, and forwards sanitized diagnostics to POST /api/client-log
// so backend server logs show real client failures alongside correlated proxy request IDs.
//
// Design rules:
//  - Never send secrets, raw image Blobs, or huge base64 strings.
//  - Never throw or recurse if /api/client-log itself fails (e.g., offline or server restart).
//  - Rate-limit + deduplicate bursts so a runaway loop cannot spam the backend.

const CLIENT_LOG_URL = "/api/client-log";
const MAX_PER_MINUTE = 15;
const DEDUPE_WINDOW_MS = 5000;

const sessionId =
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : String(Math.random()).slice(2, 10);

let stateSnapshotFn = null;
let installed = false;
const sentTimestamps = [];
const recentKeys = new Map();

// Parse opaque @google/genai ApiError JSON strings (e.g. `{"error":{"message":"","code":500,"status":""}}`)
// or generic Error objects into concise, human-readable messages for toasts and logs.
export function formatUserError(err, fallback = "Something went wrong.") {
  if (!err) return fallback;
  const raw = typeof err === "string" ? err : err.message || String(err);
  const trimmed = String(raw || "").trim();
  if (!trimmed) return fallback;

  // @google/genai wraps HTTP failures as JSON in err.message (sometimes prefixed by "ApiError: ").
  const jsonStart = trimmed.indexOf("{");
  if (jsonStart >= 0 && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart));
      const e = parsed?.error || parsed;
      const code = Number(e?.code || err?.status || 0);
      const msg = typeof e?.message === "string" ? e.message.trim() : "";
      const status = typeof e?.status === "string" ? e.status.trim() : "";
      if (msg && code) return `${msg} (HTTP ${code})`;
      if (msg) return msg;
      if (code === 500 || code === 502 || code === 504) {
        return `Server returned HTTP ${code} — the AI request timed out or failed upstream. Please try again.`;
      }
      if (code === 429) {
        return "Rate limit reached (HTTP 429) — please wait a moment and try again.";
      }
      if (code) return `Request failed (HTTP ${code}${status ? ` ${status}` : ""}).`;
    } catch {
      // Not valid JSON; fall through to raw message.
    }
  }

  return trimmed;
}

function extractErrorDetails(err) {
  if (!err) return { message: "Unknown error", status: null, requestId: "", stack: "" };
  if (typeof err === "string") return { message: err.slice(0, 600), status: null, requestId: "", stack: "" };
  let status = Number(err.status || err.code || 0) || null;
  const rawMessage = String(err.message ?? err);
  if (!status) {
    const m = /"code"\s*:\s*(\d{3})|\bHTTP\s+(\d{3})\b/i.exec(rawMessage);
    if (m) status = Number(m[1] || m[2]) || null;
  }
  let requestId = String(err.requestId || "");
  if (!requestId) {
    const rm = /"requestId"\s*:\s*"([^"]+)"/.exec(rawMessage);
    if (rm) requestId = rm[1];
  }
  return {
    message: rawMessage.slice(0, 600),
    status,
    requestId,
    stack: typeof err.stack === "string" ? err.stack.slice(0, 2000) : "",
  };
}

function safeAppMeta(extra = {}) {
  const meta = {};
  // Place caller-specific diagnostics first so they are never truncated by key caps.
  if (extra && typeof extra === "object") {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined || v === null) continue;
      if (typeof v === "boolean" || typeof v === "number") meta[k] = v;
      else meta[k] = String(v).slice(0, 240);
    }
  }
  if (typeof window !== "undefined") {
    meta.viewport = `${window.innerWidth}x${window.innerHeight}`;
  }
  if (typeof navigator !== "undefined") {
    meta.online = navigator.onLine;
    meta.sw = Boolean(navigator.serviceWorker?.controller);
  }
  if (stateSnapshotFn) {
    try {
      const s = stateSnapshotFn();
      if (s) {
        meta.model = s.editingModel;
        meta.thinking = s.thinkingLevel;
        meta.view = s.canvasViewMode;
        meta.hasPhoto = Boolean(s.sourceImage);
        meta.historyLen = s.history?.length ?? 0;
        meta.layersLen = s.studioLayers?.length ?? 0;
        if (s.activeImage?.type) meta.imgType = s.activeImage.type;
        if (s.activeImage?.size) meta.imgKB = Math.round(s.activeImage.size / 1024);
      }
    } catch {
      // Never let diagnostics crash.
    }
  }
  return meta;
}

function canSend(dedupeKey) {
  const now = Date.now();
  while (sentTimestamps.length && sentTimestamps[0] <= now - 60_000) sentTimestamps.shift();
  if (sentTimestamps.length >= MAX_PER_MINUTE) return false;
  const last = recentKeys.get(dedupeKey);
  if (last && now - last < DEDUPE_WINDOW_MS) return false;
  recentKeys.set(dedupeKey, now);
  if (recentKeys.size > 40) recentKeys.delete(recentKeys.keys().next().value);
  sentTimestamps.push(now);
  return true;
}

function sendToBackend(payload, { beacon = false } = {}) {
  if (typeof fetch !== "function" || typeof location === "undefined") return;
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  try {
    const body = JSON.stringify(payload);
    if (beacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon(CLIENT_LOG_URL, blob)) return;
    }
    fetch(CLIENT_LOG_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive: true,
      credentials: "same-origin",
    }).catch(() => {});
  } catch {
    // Logging must never throw.
  }
}

export function logError(context, err, extra = {}) {
  const details = extractErrorDetails(err);
  console.error(`[${context}]`, err, extra && Object.keys(extra).length ? extra : "");
  const dedupeKey = `error:${context}:${details.status ?? ""}:${details.message.slice(0, 120)}`;
  if (!canSend(dedupeKey)) return;
  sendToBackend({
    level: "error",
    context,
    sessionId,
    message: details.message,
    status: details.status,
    requestId: details.requestId,
    stack: details.stack,
    meta: safeAppMeta(extra),
  });
}

export function logWarn(context, message, extra = {}) {
  const msg = typeof message === "string" ? message : message?.message || String(message);
  console.warn(`[${context}]`, msg, extra && Object.keys(extra).length ? extra : "");
  const dedupeKey = `warn:${context}:${msg.slice(0, 120)}`;
  if (!canSend(dedupeKey)) return;
  sendToBackend({
    level: "warn",
    context,
    sessionId,
    message: msg.slice(0, 600),
    status: null,
    requestId: "",
    stack: "",
    meta: safeAppMeta(extra),
  });
}

// Install global browser error + unhandledrejection listeners once at app startup.
export function installGlobalErrorHandlers(getStateSnapshot) {
  stateSnapshotFn = getStateSnapshot || null;
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event) => {
    const err = event.error || new Error(event.message || "Uncaught script error");
    const extra = {
      source: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : "window.error",
    };
    const details = extractErrorDetails(err);
    const dedupeKey = `global:${details.message.slice(0, 120)}`;
    if (!canSend(dedupeKey)) return;
    sendToBackend(
      {
        level: "error",
        context: "window.error",
        sessionId,
        message: details.message,
        status: details.status,
        requestId: details.requestId,
        stack: details.stack,
        meta: safeAppMeta(extra),
      },
      { beacon: true }
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    let err;
    if (reason instanceof Error) {
      err = reason;
    } else if (typeof reason === "string") {
      err = new Error(reason);
    } else {
      let text = "Unhandled promise rejection";
      try { text = JSON.stringify(reason) || String(reason); } catch { text = String(reason); }
      err = new Error(text);
    }
    logError("window.unhandledrejection", err);
  });
}
