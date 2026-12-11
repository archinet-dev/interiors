import { describe, expect, test } from "bun:test";
import {
  isAllowedOrigin,
  MediaStore,
  optimizeGeminiResponse,
  parseRangeHeader,
  sanitizeClientLog,
  sanitizeMediaMime,
  SlidingRateLimiter,
  redactSecrets,
} from "../server/proxyUtils.js";
import { formatUserError } from "../js/logger.js";

describe("Pass 15: Gemini proxy optimization & binary media offload", () => {
  test("strips thoughtSignature and thought=true inlineData while preserving final text and images", () => {
    const store = new MediaStore({ maxEntries: 8, maxBytes: 10_000_000, ttlMs: 60_000 });
    const tinyPngB64 = Buffer.from("fake-png-bytes").toString("base64");
    const fakeThoughtSig = "A".repeat(120_000);
    const payload = {
      candidates: [
        {
          content: {
            parts: [
              { thought: true, text: "thinking about sofa" },
              { thought: true, inlineData: { mimeType: "image/png", data: "B".repeat(50_000) } },
              {
                inlineData: { mimeType: "image/png", data: tinyPngB64 },
                thoughtSignature: fakeThoughtSig,
              },
              { text: "Done." },
            ],
          },
        },
      ],
    };

    const raw = JSON.stringify(payload);
    const res = optimizeGeminiResponse(raw, store, { offloadPartThreshold: 1_000_000, offloadTotalThreshold: 1_000_000 });
    const parsed = JSON.parse(res.json);
    const parts = parsed.candidates[0].content.parts;

    expect(res.strippedSigBytes).toBe(fakeThoughtSig.length);
    expect(res.strippedThoughtImageBytes).toBe(50_000);
    expect(res.offloadedCount).toBe(0);
    expect(parts.length).toBe(3); // thought inline image dropped, thought text + final image + final text kept
    expect(parts[1].thoughtSignature).toBeUndefined();
    expect(parts[1].inlineData.data).toBe(tinyPngB64);
    expect(parts[2].text).toBe("Done.");

    // Even when mediaStore is null (stale client without x-smv-optimize), thoughtSignature is still stripped.
    const noOffload = optimizeGeminiResponse(raw, null);
    expect(noOffload.strippedSigBytes).toBe(fakeThoughtSig.length);
    expect(noOffload.offloadedCount).toBe(0);
    expect(JSON.parse(noOffload.json).candidates[0].content.parts[1].inlineData.data).toBe(tinyPngB64);
  });

  test("offloads oversized inlineData parts into MediaStore as raw binary with __SMV_MEDIA__ sentinel", () => {
    const store = new MediaStore({ maxEntries: 8, maxBytes: 10_000_000, ttlMs: 60_000 });
    const imgBytes = new Uint8Array(4096);
    for (let i = 0; i < imgBytes.length; i++) imgBytes[i] = i & 0xff;
    const b64 = Buffer.from(imgBytes).toString("base64");

    const payload = {
      candidates: [
        {
          content: {
            parts: [
              { inlineData: { mimeType: "image/png", data: b64 }, thoughtSignature: "Z".repeat(5000) },
              { inlineData: { mimeType: "image/jpeg", data: b64 } },
            ],
          },
        },
      ],
    };

    const res = optimizeGeminiResponse(JSON.stringify(payload), store, {
      offloadPartThreshold: 1024,
      offloadTotalThreshold: 2048,
    });
    const parsed = JSON.parse(res.json);
    const p0 = parsed.candidates[0].content.parts[0];
    const p1 = parsed.candidates[0].content.parts[1];

    expect(res.offloadedCount).toBe(2);
    expect(p0.inlineData.data.startsWith("__SMV_MEDIA__:")).toBe(true);
    expect(p1.inlineData.data.startsWith("__SMV_MEDIA__:")).toBe(true);
    expect(p0.thoughtSignature).toBeUndefined();

    const id0 = p0.inlineData.data.slice("__SMV_MEDIA__:".length);
    const entry0 = store.get(id0);
    expect(entry0).not.toBeNull();
    expect(entry0.mimeType).toBe("image/png");
    expect(entry0.bytes.byteLength).toBe(4096);
    expect(entry0.bytes[123]).toBe(123);
  });

  test("MediaStore enforces maxBytes eviction and TTL expiration", () => {
    let now = 1000;
    const store = new MediaStore({ maxEntries: 10, maxBytes: 500, ttlMs: 2000, now: () => now });
    const id1 = store.put(new Uint8Array(300), "image/png");
    const id2 = store.put(new Uint8Array(300), "image/png"); // evicts id1 to stay <= 500
    expect(store.get(id1)).toBeNull();
    expect(store.get(id2)).not.toBeNull();

    now = 3500; // past ttl
    expect(store.get(id2)).toBeNull();
  });

  test("parseRangeHeader handles valid single ranges and rejects invalid ranges", () => {
    expect(parseRangeHeader("bytes=0-99", 500)).toEqual({ start: 0, end: 99 });
    expect(parseRangeHeader("bytes=400-999", 500)).toEqual({ start: 400, end: 499 });
    expect(parseRangeHeader("bytes=400-", 500)).toEqual({ start: 400, end: 499 });
    expect(parseRangeHeader("bytes=600-700", 500)).toBeNull();
    expect(parseRangeHeader("items=0-5", 500)).toBeNull();
  });
});

describe("Pass 15: End-to-end error logging, sanitization, rate limiting & formatting", () => {
  test("sanitizeClientLog strips control chars, caps length, and preserves safe structured fields", () => {
    const clean = sanitizeClientLog({
      level: "error",
      context: "studio.layers\r\nFAKE_LOG",
      message: "Layer split failed\nwith\x00nulls",
      sessionId: "abc-123",
      status: 500,
      requestId: "r1234567",
      stack: "Error: boom\n" + "x".repeat(5000),
      meta: { model: "nano3", big: "y".repeat(2000) },
    });
    expect(clean.level).toBe("error");
    expect(clean.context).toBe("studio.layers FAKE_LOG");
    expect(clean.message).not.toContain("\x00");
    expect(clean.stack.length).toBeLessThanOrEqual(2000);
    expect(clean.meta.model).toBe("nano3");
    expect(clean.meta.big.length).toBeLessThanOrEqual(300);

    const noStatus = sanitizeClientLog({ message: "hi", status: null });
    expect(noStatus.status).toBeNull();
    expect(sanitizeClientLog(["not", "an", "object"])).toBeNull();
    expect(sanitizeMediaMime("text/html")).toBe("application/octet-stream");
    expect(sanitizeMediaMime("image/png; charset=binary")).toBe("image/png");

    // Reverse-proxy TLS termination (Replit Autoscale): browser Origin is https, internal Bun URL is http.
    const internalUrl = new URL("http://outlouddesign.replit.app/api/client-log");
    expect(isAllowedOrigin("https://outlouddesign.replit.app", internalUrl, "https")).toBe(true);
    expect(isAllowedOrigin("https://outlouddesign.replit.app", internalUrl, "")).toBe(true);
    expect(isAllowedOrigin("https://evil.example.com", internalUrl, "https")).toBe(false);
  });

  test("redactSecrets removes Google API keys from upstream error strings", () => {
    const raw = "Upstream failed for https://example.com/?key=AIzaSySecretKey1234567890123456789&alt=json";
    const redacted = redactSecrets(raw, "AIzaSySecretKey1234567890123456789");
    expect(redacted).not.toContain("AIzaSySecretKey1234567890123456789");
    expect(redacted).toContain("[REDACTED]");
  });

  test("SlidingRateLimiter enforces per-key request quota", () => {
    let now = 10_000;
    const rl = new SlidingRateLimiter({ maxRequests: 2, windowMs: 1000, now: () => now });
    expect(rl.allow("1.2.3.4")).toBe(true);
    expect(rl.allow("1.2.3.4")).toBe(true);
    expect(rl.allow("1.2.3.4")).toBe(false);
    now += 1001;
    expect(rl.allow("1.2.3.4")).toBe(true);
  });

  test("formatUserError turns opaque ApiError JSON into clear user-facing diagnostics", () => {
    const opaque = new Error('{"error":{"message":"","code":500,"status":""}}');
    expect(formatUserError(opaque)).toContain("500");
    expect(formatUserError(opaque)).not.toContain('{"error":');

    const detailed = new Error('{"error":{"message":"Quota exceeded for model","code":429,"status":"RESOURCE_EXHAUSTED"}}');
    expect(formatUserError(detailed)).toContain("Quota exceeded for model");
    expect(formatUserError(detailed)).toContain("429");

    expect(formatUserError(new Error("Network down"))).toBe("Network down");
  });
});
