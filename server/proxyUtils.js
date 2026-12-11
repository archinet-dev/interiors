// server/proxyUtils.js — zero-dependency proxy optimization, binary media offload,
// structured logging helpers, secret redaction, and client-log sanitization (Pass 15).

export const MEDIA_SENTINEL_PREFIX = "__SMV_MEDIA__:";

const SAFE_MEDIA_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "application/octet-stream",
]);

export function sanitizeMediaMime(mime) {
  const base = String(mime || "").split(";")[0].trim().toLowerCase();
  return SAFE_MEDIA_MIMES.has(base) ? base : "application/octet-stream";
}

// Bounded in-memory TTL store for offloaded binary media (RGBA layers, 8K PNGs, etc.).
// Lets /api/genai/* return a tiny ~2 KB JSON envelope (well under Replit Autoscale / Cloud Run's
// 32 MiB non-streaming HTTP response cap) while the browser streams raw binary blobs from /api/media/:id.
export class MediaStore {
  constructor({ maxEntries = 32, maxBytes = 256 * 1024 * 1024, ttlMs = 5 * 60_000, now = () => Date.now() } = {}) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = new Map();
    this.totalBytes = 0;
  }

  purgeExpired() {
    const t = this.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt <= t) {
        this.totalBytes -= entry.bytes.byteLength;
        this.entries.delete(id);
      }
    }
  }

  put(bytes, mimeType = "application/octet-stream") {
    this.purgeExpired();
    const size = bytes.byteLength;
    if (size === 0 || size > this.maxBytes) return null;
    while (
      this.entries.size > 0 &&
      (this.entries.size >= this.maxEntries || this.totalBytes + size > this.maxBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      const oldest = this.entries.get(oldestKey);
      this.totalBytes -= oldest.bytes.byteLength;
      this.entries.delete(oldestKey);
    }
    const id = crypto.randomUUID();
    this.entries.set(id, {
      bytes,
      mimeType: sanitizeMediaMime(mimeType),
      expiresAt: this.now() + this.ttlMs,
    });
    this.totalBytes += size;
    return id;
  }

  get(id) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.totalBytes -= entry.bytes.byteLength;
      this.entries.delete(id);
      return null;
    }
    return entry;
  }
}

// Parse a single HTTP byte Range header (e.g. "bytes=0-1048575" or "bytes=1048576-").
// Returns { start, end } (inclusive) or null if malformed / unsatisfiable.
export function parseRangeHeader(header, totalLength) {
  if (!header || typeof header !== "string" || totalLength <= 0) return null;
  const m = /^bytes=(\d+)-(\d*)$/i.exec(header.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === "" ? totalLength - 1 : Math.min(Number(m[2]), totalLength - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalLength || end < start) {
    return null;
  }
  return { start, end };
}

// Optimize a Gemini generateContent JSON response before returning it to the browser:
//  1. Strip unused `thoughtSignature` / `thought_signature` fields (15-21 MB each on NB3!).
//  2. Drop `part.thought === true` inline image blobs (the browser never renders thought drafts).
//  3. Offload large `inlineData.data` payloads into MediaStore as raw binary so the JSON stays
//     tiny (~2 KB) and individual files can be downloaded cleanly (even via HTTP Range for 8K PNGs).
export function optimizeGeminiResponse(
  rawText,
  mediaStore,
  { offloadPartThreshold = 2_000_000, offloadTotalThreshold = 6_000_000 } = {}
) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      json: rawText,
      strippedSigBytes: 0,
      strippedThoughtImageBytes: 0,
      offloadedCount: 0,
      offloadedBytes: 0,
    };
  }

  let strippedSigBytes = 0;
  let strippedThoughtImageBytes = 0;
  let totalInlineChars = 0;
  const inlineRefs = [];

  for (const candidate of parsed?.candidates ?? []) {
    const parts = candidate?.content?.parts;
    if (!Array.isArray(parts)) continue;
    const kept = [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      if (typeof part.thoughtSignature === "string") {
        strippedSigBytes += part.thoughtSignature.length;
        delete part.thoughtSignature;
      }
      if (typeof part.thought_signature === "string") {
        strippedSigBytes += part.thought_signature.length;
        delete part.thought_signature;
      }
      const inline = part.inlineData || part.inline_data;
      if (part.thought && inline?.data) {
        strippedThoughtImageBytes += inline.data.length;
        continue; // drop intermediate thought image blob
      }
      if (inline && typeof inline.data === "string" && inline.data.length > 0) {
        totalInlineChars += inline.data.length;
        inlineRefs.push(inline);
      }
      kept.push(part);
    }
    candidate.content.parts = kept;
  }

  let offloadedCount = 0;
  let offloadedBytes = 0;
  const shouldOffloadAll = mediaStore && totalInlineChars > offloadTotalThreshold;

  if (mediaStore && inlineRefs.length > 0) {
    for (const inline of inlineRefs) {
      if (shouldOffloadAll || inline.data.length > offloadPartThreshold) {
        // Buffer IS a Uint8Array — avoids doubling peak RAM on large 4K/8K PNGs.
        const bytes = Buffer.from(inline.data, "base64");
        if (bytes.byteLength === 0) continue;
        const mimeType = sanitizeMediaMime(inline.mimeType || inline.mime_type);
        const id = mediaStore.put(bytes, mimeType);
        if (!id) continue; // single entry exceeded store maxBytes; leave inline
        inline.data = `${MEDIA_SENTINEL_PREFIX}${id}`;
        offloadedCount++;
        offloadedBytes += bytes.byteLength;
      }
    }
  }

  return {
    json: JSON.stringify(parsed),
    strippedSigBytes,
    strippedThoughtImageBytes,
    offloadedCount,
    offloadedBytes,
  };
}

// Redact API key occurrences and ?key= query parameters before writing error snippets to logs.
export function redactSecrets(text, secret) {
  let out = String(text ?? "");
  if (secret) out = out.split(secret).join("[REDACTED]");
  out = out.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
  return out;
}

function cleanLine(val, maxLen) {
  return String(val ?? "")
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function cleanMultiline(val, maxLen) {
  return String(val ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, "")
    .trim()
    .slice(0, maxLen);
}

// Validate & sanitize a client error report sent to POST /api/client-log.
export function sanitizeClientLog(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const rawLevel = String(body.level || "error").toLowerCase();
  const level = rawLevel === "warn" || rawLevel === "info" ? rawLevel : "error";
  const context = cleanLine(body.context || "client", 80);
  const message = cleanLine(body.message || "Unknown client error", 600);
  const sessionId = cleanLine(body.sessionId || "", 40);
  const requestId = cleanLine(body.requestId || "", 40);
  const status =
    body.status !== null && body.status !== undefined && body.status !== "" && Number.isFinite(Number(body.status))
      ? Number(body.status)
      : null;
  const stack = body.stack ? cleanMultiline(body.stack, 2000) : "";

  const meta = {};
  if (body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)) {
    let count = 0;
    for (const [k, v] of Object.entries(body.meta)) {
      if (count >= 24) break;
      const key = cleanLine(k, 40);
      if (!key) continue;
      if (typeof v === "boolean" || typeof v === "number") meta[key] = v;
      else if (v !== null && v !== undefined) meta[key] = cleanLine(v, 300);
      count++;
    }
  }

  return { level, context, message, sessionId, requestId, status, stack, meta };
}

// Verify Origin header matches this server's host (accounting for reverse-proxy TLS termination
// where browsers send `https://host` while the internal Bun listener sees `http://host`).
export function isAllowedOrigin(originHeader, reqUrl, forwardedProto = "") {
  if (!originHeader) return true;
  let orig;
  try {
    orig = new URL(originHeader);
  } catch {
    return false;
  }
  if (orig.host.toLowerCase() !== reqUrl.host.toLowerCase()) return false;
  const expectedProto = forwardedProto
    ? `${forwardedProto.split(",")[0].trim().toLowerCase()}:`
    : reqUrl.protocol.toLowerCase();
  // Allow exact protocol match, or https Origin when internal proxy omitted x-forwarded-proto.
  return orig.protocol === expectedProto || (orig.protocol === "https:" && reqUrl.protocol === "http:");
}

// Per-IP sliding-window rate limiter with bounded key capacity.
export class SlidingRateLimiter {
  constructor({ maxRequests = 30, windowMs = 60_000, maxKeys = 500, now = () => Date.now() } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.now = now;
    this.buckets = new Map();
  }

  allow(key) {
    const t = this.now();
    const cutoff = t - this.windowMs;
    let stamps = this.buckets.get(key);
    if (!stamps) {
      if (this.buckets.size >= this.maxKeys) {
        this.buckets.delete(this.buckets.keys().next().value);
      }
      stamps = [];
      this.buckets.set(key, stamps);
    }
    while (stamps.length && stamps[0] <= cutoff) stamps.shift();
    if (stamps.length >= this.maxRequests) return false;
    stamps.push(t);
    return true;
  }
}
