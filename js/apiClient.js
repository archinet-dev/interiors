// apiClient.js — the ONE chokepoint for every @google/genai SDK call (constraint H1).
//
// The SDK is pointed at our same-origin proxy (`/api/genai`) via httpOptions.baseUrl. The
// browser never holds a real key: the placeholder below is not a secret — the server injects
// the real GEMINI_API_KEY into the upstream request. Switching from this local proxy to a
// production proxy (or, in a managed runtime, direct calls) is a one-line baseUrl change here
// and nothing else in the app moves.
//
// Pass 11 (2026-12-11): Upgraded to Gemini Nano Banana 3 (`gemini-nano-banana-3`), Nano Banana 2.1
// (`gemini-nano-banana-2.1`), and Gemini 4 Hydrogen (`gemini-4-hydrogen`). All wire shapes were
// live-verified against v1beta before coding.

import { GoogleGenAI } from "@google/genai";
import { alignDecomposedLayers } from "./cad/layerAlign.js";

// Verified-available model IDs (live-verified 2026-12-11 against v1beta/models + endpoint probes).
// Kept as constants so a rename is a single edit here (constraint H5).
export const MODELS = {
  nano3: "gemini-nano-banana-3", // Nano Banana 3 — flagship default (hard masks, alpha, 8K, SVG, depth/normals)
  fast: "gemini-nano-banana-2.1", // Nano Banana 2.1 — faster, lighter iteration tier with Search grounding
  lite: "gemini-3.1-flash-lite-image", // Nano Banana 2 Lite — ~4 s targeted draft previews
  vision: "gemini-4-hydrogen", // Gemini 4 Hydrogen — tap-to-select + spatial/architectural reasoning
};

// Map state.editingModel (including legacy 'flash'/'pro' values) to a model ID.
export function resolveEditModel(key) {
  if (key === "fast" || key === "flash") return MODELS.fast;
  return MODELS.nano3;
}

// Same-origin proxy base. The SDK appends /v1beta/models/... to this.
const PROXY_BASE = `${location.origin}/api/genai`;

// apiKey is a non-secret placeholder; the proxy overrides auth with the real key server-side.
// Exported so other modules (e.g. voiceSession.js) reuse this single instance rather than
// each constructing their own — apiClient.js stays the one @google/genai chokepoint (H1).
export const ai = new GoogleGenAI({
  apiKey: "managed-by-proxy",
  httpOptions: {
    baseUrl: PROXY_BASE,
    apiVersion: "v1beta",
    headers: { "x-smv-optimize": "1" },
  },
});

// Build an EXIF-aligned base PNG + binary white-on-black PNG mask for Nano Banana 3 hard-mask
// editing (white > 127 = editable, black <= 127 = preserved pixel-faithfully).
// Returns { baseBlob, maskBlob } when the image fits NB3's hard-mask budget (512px–2K patches,
// aspect <= 8:1), or null so callers gracefully fall back to bounding-box prompt scoping.
async function buildHardMaskPair(blob, target) {
  if (!target?.box && !target?.polygon) return null;
  let bmp;
  try {
    bmp = await createImageBitmap(blob);
    const { width: w, height: h } = bmp;
    const patches = Math.ceil(w / 32) * Math.ceil(h / 32);
    const aspect = Math.max(w / h, h / w);
    // Hard mask spec: base_image must be >= 512px per side and within the 2K patch budget (<= 2048).
    if (w < 512 || h < 512 || patches > 2048 || aspect > 8) return null;

    // Normalize base image into an EXIF-oriented canvas PNG/JPEG so pixel dimensions match mask 1:1.
    const baseCanvas = document.createElement("canvas");
    baseCanvas.width = w;
    baseCanvas.height = h;
    baseCanvas.getContext("2d").drawImage(bmp, 0, 0, w, h);

    const maskCanvas = document.createElement("canvas");
    maskCanvas.width = w;
    maskCanvas.height = h;
    const ctx = maskCanvas.getContext("2d");
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#ffffff";
    // Slight feather/dilation (~1.2% of short side) lets NB3 blend contact shadows cleanly at edges.
    const dilate = Math.max(6, Math.round(Math.min(w, h) * 0.012));
    ctx.lineWidth = dilate;
    ctx.lineJoin = "round";

    if (Array.isArray(target.polygon) && target.polygon.length >= 3) {
      ctx.beginPath();
      target.polygon.forEach(([py, px], idx) => {
        const x = (px / 1000) * w;
        const y = (py / 1000) * h;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (Array.isArray(target.box) && target.box.length === 4) {
      const [ymin, xmin, ymax, xmax] = target.box;
      const x = Math.max(0, (xmin / 1000) * w - dilate / 2);
      const y = Math.max(0, (ymin / 1000) * h - dilate / 2);
      const bw = Math.min(w - x, ((xmax - xmin) / 1000) * w + dilate);
      const bh = Math.min(h - y, ((ymax - ymin) / 1000) * h + dilate);
      ctx.fillRect(x, y, Math.max(1, bw), Math.max(1, bh));
    }

    const [baseBlob, maskBlob] = await Promise.all([
      new Promise((resolve) => baseCanvas.toBlob(resolve, "image/png")),
      new Promise((resolve) => maskCanvas.toBlob(resolve, "image/png")),
    ]);
    if (!baseBlob || !maskBlob) return null;
    return { baseBlob, maskBlob };
  } catch (err) {
    console.warn("[apiClient] hard-mask build failed, falling back to bbox prompt:", err);
    return null;
  } finally {
    bmp?.close();
  }
}

// Edit an image with a natural-language instruction. Returns { image: Blob, grounding, hardMasked }.
// - `references` (Pass 6/11): up to 14 extra Blobs (items, furniture, materials).
// - `target` (Pass 8/11): { label, box, polygon }. On Nano Banana 3, uses pixel-locked hard binary
//   PNG masks (`BASE_IMAGE` + `MASK`) when within the 2K budget; falls back to bbox prompt scoping.
// - `opts.grounded` (Pass 9/11): Google Web + Image Search grounding (supported on both NB3 & NB2.1).
// - `opts.thinkingLevel` (Pass 11): 'minimal' | 'medium' | 'high'.
export async function editImage(blob, prompt, model = MODELS.nano3, references = [], target = null, opts = {}) {
  const canHardMask = Boolean(target) && model === MODELS.nano3;
  const maskPair = canHardMask ? await buildHardMaskPair(blob, target) : null;

  const scoped = maskPair
    ? `Edit ONLY the ${target.label} inside the white masked region of the room photo. Apply the following instruction cleanly and realistically, matching the existing perspective, scale, and lighting while leaving all unmasked black areas untouched: ${prompt}`
    : target
      ? `Edit ONLY the ${target.label} located within the normalized bounding box [${target.box.join(", ")}] of the image (0-1000 scale, [ymin, xmin, ymax, xmax]). Apply the following instruction to that object/region alone and keep every other part of the image EXACTLY unchanged, including lighting and geometry: ${prompt}`
      : prompt;

  const text = references.length
    ? `${scoped}

The room photo is the base scene. Each additional reference image is a photo of a specific item, piece of furniture, or material (e.g. tile, wallpaper, fabric, decor) supplied by the user. When the instruction refers to such an item or material, reproduce it faithfully in the room at a realistic scale; otherwise ignore the reference images. Always return the edited ROOM image, never a standalone reference image.`
    : scoped;

  // Grounding with Google Web + Image Search is supported on Nano Banana 3 and Nano Banana 2.1
  // (not Lite). Searching is model-discretionary, so grounded requests include an explicit nudge.
  const grounded = Boolean(opts.grounded) && (model === MODELS.nano3 || model === MODELS.fast);
  const finalPrompt = grounded
    ? `${text}

If this change involves furniture, decor, paint, or materials, search the web (including image search) for real, currently-sold products matching the request and base the change faithfully on one of them.`
    : text;

  const parts = [];
  if (maskPair) {
    // Hard mask-based editing (live-verified 2026-12-11 on v1beta generateContent).
    parts.push({
      inlineData: { mimeType: "image/png", data: await blobToBase64(maskPair.baseBlob) },
      imageMetadata: { referenceType: "BASE_IMAGE" },
    });
    parts.push({
      inlineData: { mimeType: "image/png", data: await blobToBase64(maskPair.maskBlob) },
      imageMetadata: { referenceType: "MASK" },
    });
  } else {
    parts.push({
      inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) },
    });
  }
  for (const ref of references) {
    parts.push({ inlineData: { mimeType: ref.type || "image/jpeg", data: await blobToBase64(ref) } });
  }
  parts.push({ text: finalPrompt });

  const config = {};
  if (grounded) {
    config.tools = [{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }];
  }
  if (opts.thinkingLevel && (model === MODELS.nano3 || model === MODELS.fast)) {
    config.thinkingConfig = { thinkingLevel: opts.thinkingLevel };
  }

  const request = { model, contents: [{ role: "user", parts }] };
  if (Object.keys(config).length) request.config = config;

  const response = await ai.models.generateContent(request);
  return {
    image: await firstImageFromResponse(response),
    grounding: grounded ? extractGrounding(response) : null,
    hardMasked: Boolean(maskPair),
  };
}

// Extract a selected object from the room photo onto a true transparent RGBA PNG (Pass 11).
// Uses Nano Banana 3 native alpha transparency (`imageConfig.background: "transparent"`).
export async function extractObjectCutout(blob, target, { thinkingLevel = "medium", imageSize = "2K" } = {}) {
  const label = target?.label || "selected object";
  const loc = target?.box ? ` located around normalized bounding box [${target.box.join(", ")}] (0-1000 scale)` : "";
  const prompt = `Segment and extract ONLY the ${label}${loc} onto a transparent background. Center the isolated object on the canvas with even transparent margins, preserve all fine edge details, textures, and lighting, and remove all surrounding room surfaces, shadows, and other objects.`;

  const response = await ai.models.generateContent({
    model: MODELS.nano3,
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
          { text: prompt },
        ],
      },
    ],
    config: {
      thinkingConfig: { thinkingLevel },
      imageConfig: { background: "transparent", imageSize },
    },
  });
  return await firstImageFromResponse(response);
}

// Pull the display-worthy grounding facts out of a response: real-source links, the queries the
// model ran, and the ToS-required search-suggestions HTML. Null when the model didn't ground.
function extractGrounding(response) {
  const gm = response?.candidates?.[0]?.groundingMetadata || response?.candidates?.[0]?.grounding_metadata;
  if (!gm) return null;
  const chunks = (gm.groundingChunks || gm.grounding_chunks || [])
    .map((c) => {
      const src = c.web || c.image || c.retrievedContext || c.retrieved_context || {};
      return { title: src.title || "", uri: src.uri || src.sourceUri || src.source_uri || src.imageUri || src.image_uri || "" };
    })
    .filter((c) => c.uri);
  const sep = gm.searchEntryPoint || gm.search_entry_point;
  return {
    chunks,
    queries: gm.webSearchQueries || gm.web_search_queries || [],
    renderedContent: sep?.renderedContent || sep?.rendered_content || "",
  };
}

// Locate a single object or region in the image (Pass 8/11 tap-to-select). Ask by tap point OR by
// natural-language query ("the grey sofa", "the empty corner"). Returns
//   { label, box: [ymin, xmin, ymax, xmax], polygon: [[y, x], ...] | null }   (all 0-1000)
// or null when the model finds nothing. Routed to MODELS.vision (gemini-4-hydrogen, low thinking —
// live-verified 2026-12-11; minimal thinking returns 400 on Gemini 4 Hydrogen).
export async function locateObject(blob, { point, query }) {
  const ask = point
    ? `A user tapped the image at the normalized point y=${point[0]}, x=${point[1]} (0-1000 scale). Identify the single distinct object or surface at exactly that point.`
    : `Find the following in the image: ${query}. Identify the single best-matching object or region.`;
  const text = `${ask}
Return a JSON array with EXACTLY ONE entry: {"label": <2-4 word name>, "box_2d": [ymin, xmin, ymax, xmax] on a 0-1000 normalized scale, "polygon": the object's outline as 8-24 [y, x] vertices (0-1000 scale, in drawing order)}. If nothing identifiable is there, return [].`;

  const response = await ai.models.generateContent({
    model: MODELS.vision,
    contents: [
      { text },
      { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
    ],
    config: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingLevel: "low" },
    },
  });

  let raw = (response?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "[]").trim();
  raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  if (!raw.startsWith("{")) {
    const a0 = raw.indexOf("[");
    const a1 = raw.lastIndexOf("]");
    if (a0 >= 0 && a1 > a0) raw = raw.slice(a0, a1 + 1);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const o0 = raw.indexOf("{");
    let depth = 0;
    for (let i = o0; i >= 0 && i < raw.length; i++) {
      if (raw[i] === "{") depth++;
      else if (raw[i] === "}" && --depth === 0) {
        try { parsed = [JSON.parse(raw.slice(o0, i + 1))]; } catch {}
        break;
      }
    }
    if (!parsed) return null;
  }
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!entry) return null;

  const clamp = (n) => Math.max(0, Math.min(1000, Math.round(Number(n) || 0)));
  const box = Array.isArray(entry.box_2d) && entry.box_2d.length === 4 ? entry.box_2d.map(clamp) : null;
  if (!box || box[2] <= box[0] || box[3] <= box[1]) return null;

  let polygon = null;
  if (Array.isArray(entry.polygon)) {
    const pts = entry.polygon
      .filter((v) => Array.isArray(v) && v.length === 2)
      .map(([y, x]) => [clamp(y), clamp(x)]);
    if (pts.length >= 3) polygon = pts;
  }
  return { label: String(entry.label || "object").slice(0, 60), box, polygon };
}

// Aspect ratios accepted by Nano Banana 3 & 2.1 in imageConfig (includes new 4:1, 1:4, 8:1, 1:8).
export const SUPPORTED_RATIOS = [
  "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9", "4:1", "1:4", "8:1", "1:8",
];

// Nearest supported ratio for a width/height (compared in log space).
export function nearestSupportedRatio(width, height) {
  const target = Math.log(width / height);
  let best = SUPPORTED_RATIOS[0];
  let bestDist = Infinity;
  for (const r of SUPPORTED_RATIOS) {
    const [w, h] = r.split(":").map(Number);
    const dist = Math.abs(Math.log(w / h) - target);
    if (dist < bestDist) {
      bestDist = dist;
      best = r;
    }
  }
  return best;
}

// Decode a Blob's pixel dimensions using createImageBitmap.
async function decodeDims(blob) {
  const bmp = await createImageBitmap(blob);
  const dims = { width: bmp.width, height: bmp.height };
  bmp.close();
  return dims;
}

// Direct upsampling via Nano Banana 3 (`imageConfig.task: "UPSCALE"`) to '2K', '4K', or '8K'.
// Per NB3 rules (live-verified 2026-12-11): image-only input (NO text prompt) and NO aspectRatio
// (composition & exact aspect ratio are preserved automatically). For 8K on <2K-tier inputs
// (<= 2048 32x32 patches and long side < 4096), automatically chains 2K -> 8K in two steps.
export async function upscaleImage(blob, imageSize = "2K") {
  let source = blob;
  if (imageSize === "8K") {
    const { width, height } = await decodeDims(blob);
    const patches = Math.ceil(width / 32) * Math.ceil(height / 32);
    if (patches <= 2048 && Math.max(width, height) < 4096) {
      // For panoramic inputs already >= 2048 wide, step via 4K so the intermediate exceeds 2048 patches.
      source = await upscaleImage(blob, Math.max(width, height) >= 2048 ? "4K" : "2K");
    }
  }
  const response = await ai.models.generateContent({
    model: MODELS.nano3,
    contents: [
      {
        role: "user",
        parts: [{ inlineData: { mimeType: source.type || "image/jpeg", data: await blobToBase64(source) } }],
      },
    ],
    config: {
      imageConfig: { task: "UPSCALE", imageSize },
    },
  });
  return await firstImageFromResponse(response);
}

// Render the image for export (Pass 7/11):
// - Pure upscale (`!expand && imageSize`): uses Nano Banana 3 direct upsampling (`UPSCALE`) for
//   pixel-faithful 2K / 4K / 8K preservation without aspect-ratio drift.
// - Generative expand (`expand`): outpaints seamlessly to the chosen aspectRatio; if 8K is
//   requested alongside expand, expands cleanly at 2K first then chains direct 8K UPSCALE.
export async function renderForExport(blob, { aspectRatio, imageSize, expand, model = MODELS.nano3 }) {
  if (!expand && imageSize) {
    return upscaleImage(blob, imageSize);
  }
  const prompt =
    "Extend this interior scene outward to completely fill the new canvas. Keep everything already in the photo exactly as it is — same furniture, geometry, lighting, and style — and generate a seamless, realistic continuation of the room to fill the added space. Do not crop, stretch, or restyle the existing content.";

  const expandSize = imageSize === "8K" ? "2K" : imageSize;
  const targetModel = imageSize ? MODELS.nano3 : model;
  const response = await ai.models.generateContent({
    model: targetModel,
    contents: [
      { text: prompt },
      { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
    ],
    config: { imageConfig: expandSize ? { aspectRatio, imageSize: expandSize } : { aspectRatio } },
  });
  const expanded = await firstImageFromResponse(response);
  return imageSize === "8K" ? upscaleImage(expanded, "8K") : expanded;
}

const MEDIA_SENTINEL_PREFIX = "__SMV_MEDIA__:";
const MEDIA_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB Range slices stay safely below cloud proxy caps

// Download an offloaded binary asset from /api/media/:id in 16 MB Range slices (1 round-trip for
// files <= 16 MB; seamless chunked download for giant 8K PNGs) without base64 on the main thread.
async function fetchOffloadedMedia(id, mimeType) {
  const url = `${location.origin}/api/media/${encodeURIComponent(id)}`;
  const chunks = [];
  let offset = 0;
  let total = Infinity;
  let finalMime = mimeType;

  let sawFullResponse = false;
  while (offset < total) {
    const end = Math.min(offset + MEDIA_CHUNK_BYTES - 1, Number.isFinite(total) ? total - 1 : offset + MEDIA_CHUNK_BYTES - 1);
    const res = await fetch(url, {
      headers: { Range: `bytes=${offset}-${end}` },
      credentials: "same-origin",
    });
    if (!res.ok && res.status !== 206) {
      throw new Error(`Failed to fetch media asset (HTTP ${res.status}).`);
    }
    const ct = res.headers.get("content-type");
    if (ct && !ct.includes("octet-stream")) finalMime = ct;
    const chunk = await res.arrayBuffer();

    if (res.status === 200) {
      chunks.push(chunk);
      sawFullResponse = true;
      break;
    }
    const cr = res.headers.get("content-range");
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(cr || "");
    if (!m) throw new Error("Malformed Content-Range header while downloading media asset.");
    const rangeStart = Number(m[1]);
    const rangeEnd = Number(m[2]);
    total = Number(m[3]);
    const nextOffset = rangeEnd + 1;
    if (rangeStart !== offset || nextOffset <= offset || chunk.byteLength === 0) {
      throw new Error("Truncated or non-contiguous media range response.");
    }
    chunks.push(chunk);
    offset = nextOffset;
  }
  if (!sawFullResponse && (!Number.isFinite(total) || offset < total)) {
    throw new Error("Incomplete media download.");
  }

  return new Blob(chunks, { type: finalMime || "image/png" });
}

async function resolveInlineMedia(inline, fallbackMime = "image/png") {
  const mimeType = inline.mimeType || inline.mime_type || fallbackMime;
  if (typeof inline.data === "string" && inline.data.startsWith(MEDIA_SENTINEL_PREFIX)) {
    const id = inline.data.slice(MEDIA_SENTINEL_PREFIX.length);
    const blob = await fetchOffloadedMedia(id, mimeType);
    return { blob, mimeType: blob.type || mimeType };
  }
  const bytes = base64ToBytes(inline.data);
  return { blob: new Blob([bytes], { type: mimeType }), mimeType, bytes };
}

// Defensive parse (Risk R2): scan ALL candidates, and all non-thought parts within each, for the
// first inline image; tolerate snake_case and transparent server-offloaded binary media.
export async function firstImageFromResponse(response) {
  const candidates = response?.candidates ?? [];
  let firstText;
  for (const candidate of candidates) {
    const parts = candidate?.content?.parts ?? [];
    for (const part of parts) {
      if (part.thought) continue;
      const inline = part.inlineData || part.inline_data;
      if (inline?.data) {
        const { blob } = await resolveInlineMedia(inline, "image/jpeg");
        return blob;
      }
      if (firstText === undefined && part.text) firstText = part.text;
    }
  }
  throw new Error(
    firstText ? `The model returned no image. It said: "${firstText}"` : "The model returned no image."
  );
}

// Extract ALL non-thought inline image/SVG parts (used by SVG layering and multi-layer decomposition),
// resolving any server-offloaded binary blobs in parallel.
export async function allMediaFromResponse(response) {
  const inlineParts = [];
  for (const candidate of response?.candidates ?? []) {
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thought) continue;
      const inline = part.inlineData || part.inline_data;
      if (inline?.data) inlineParts.push(inline);
    }
  }
  return Promise.all(inlineParts.map((inline) => resolveInlineMedia(inline, "image/png")));
}

// --- Pass 12: Architectural Drawings (Layered SVG) + Scene Layer Decomposition ---

const DRAWING_PROMPTS = {
  "floor-plan": {
    label: "2D Floor Plan",
    prompt:
      "Create a crisp, professional architectural 2D orthographic floor plan derived from this room photograph. Use clean CAD-style black linework on white background with organized vector layers (<g id=\"walls\">, <g id=\"doors_windows\">, <g id=\"furniture\">, <g id=\"annotations\">), showing wall thickness, window/door swings, accurate furniture footprints and clearances, north/entry indicator, and clear editable text labels for each key item and zone.",
  },
  elevation: {
    label: "Interior Elevation",
    prompt:
      "Create a crisp, professional architectural interior wall elevation drawing derived from the primary focal wall and built-ins in this room photograph. Use clean CAD-style orthographic linework on white background with organized vector layers (<g id=\"walls\">, <g id=\"millwork_openings\">, <g id=\"furniture\">, <g id=\"annotations\">), datum lines for floor and ceiling, material/finish callouts, and editable text labels.",
  },
  rcp: {
    label: "Reflected Ceiling & Lighting Plan",
    prompt:
      "Create a crisp architectural Reflected Ceiling Plan (RCP) and lighting layout derived from this room photograph. Use clean CAD-style orthographic linework on white background with organized vector layers (<g id=\"walls\">, <g id=\"ceiling_grid\">, <g id=\"lighting\">, <g id=\"annotations\">), showing ceiling boundaries, pendants, recessed downlights, floor/table lamp circuits, and a compact lighting symbol legend with editable text.",
  },
  axonometric: {
    label: "Axonometric Cutaway",
    prompt:
      "Create a clean architectural 30/60 isometric cutaway diagram of this room photograph showing the floor plane, two cutaway walls, window openings, and all major furniture pieces in accurate spatial proportion. Use crisp technical architectural illustration linework with subtle flat architectural fills and organized vector layers (<g id=\"shell\">, <g id=\"furniture\">, <g id=\"annotations\">) plus clean callout labels.",
  },
};

// Generate an editable layered SVG (`image/svg+xml`) + flattened PNG preview via Nano Banana 3
// `imageConfig.task: "SVG_LAYERING"` (live-verified 2026-12-11).
export async function generateLayeredDrawing(blob, kind = "floor-plan", { thinkingLevel = "medium", scaleMeters = 2.7 } = {}) {
  const spec = DRAWING_PROMPTS[kind] || DRAWING_PROMPTS["floor-plan"];
  const prompt = `${spec.prompt} Assume a reference ceiling height of ${Number(scaleMeters).toFixed(2)} meters for proportional architectural scale.`;

  const response = await ai.models.generateContent({
    model: MODELS.nano3,
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
          { text: prompt },
        ],
      },
    ],
    config: {
      thinkingConfig: { thinkingLevel },
      imageConfig: { task: "SVG_LAYERING", aspectRatio: "4:3", imageSize: "2K" },
    },
  });

  const media = await allMediaFromResponse(response);
  const svgPart = media.find((m) => m.mimeType.includes("svg"));
  const pngPart = media.find((m) => m.mimeType.includes("png") || m.mimeType.includes("jpeg"));
  if (!svgPart && !pngPart) {
    throw new Error("Nano Banana 3 returned no drawing output. Try again with a clearer room photo.");
  }
  const svgText = svgPart
    ? svgPart.bytes
      ? new TextDecoder().decode(svgPart.bytes)
      : await svgPart.blob.text()
    : "";
  return {
    kind,
    label: spec.label,
    svgText,
    pngBlob: pngPart?.blob || svgPart?.blob || null,
  };
}

// Estimate architectural dimensions & FF&E finish specifications using Gemini 4 Hydrogen (low thinking).
export async function generateArchitecturalNotes(blob, { scaleMeters = 2.7 } = {}) {
  const prompt = `You are a licensed interior architect reviewing this room photograph. Assuming a ceiling height of ${Number(scaleMeters).toFixed(2)} meters, estimate the room's layout and return JSON with this exact schema:
{
  "roomType": "Living Room",
  "estimatedWidthMeters": 5.2,
  "estimatedDepthMeters": 4.4,
  "ceilingHeightMeters": ${Number(scaleMeters).toFixed(2)},
  "styleSummary": "1-sentence architectural style & palette summary",
  "finishes": [{"surface": "Walls", "spec": "Matte warm limewash"}, {"surface": "Flooring", "spec": "Wide-plank white oak"}],
  "ffeSchedule": [{"code": "F-01", "item": "Sectional Sofa", "material": "Boucle / Walnut", "approxDimensions": "2.6m W x 1.0m D"}]
}
Keep finishes to 3-5 items and ffeSchedule to 4-8 major items visible in the room.`;

  const response = await ai.models.generateContent({
    model: MODELS.vision,
    contents: [
      { text: prompt },
      { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
    ],
    config: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingLevel: "low" },
    },
  });

  const raw = (response?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "{}")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    return JSON.parse(raw);
  } catch {
    return {
      roomType: "Interior Space",
      estimatedWidthMeters: 5.0,
      estimatedDepthMeters: 4.5,
      ceilingHeightMeters: Number(scaleMeters),
      styleSummary: "",
      finishes: [],
      ffeSchedule: [],
    };
  }
}

// Decompose the current room into 4 full-canvas registered PNG layers in one Nano Banana 3 call:
// Layer 0 = clean inpainted architectural shell (walls/floor/ceiling/windows), Layers 1-3 =
// transparent RGBA foreground layers in physical back-to-front z-order at exact original coordinates.
// Pass 16: omit `aspectRatio` so NB3 preserves the exact input aspect ratio natively (avoiding
// aspect-snap drift), use `high` thinking for tight spatial registration, and run zero-dep optical
// auto-registration (`alignDecomposedLayers`) to snap any drifted/enlarged foreground layer back.
export async function decomposeRoomLayers(blob, { thinkingLevel = "high" } = {}) {
  const effectiveThinking = thinkingLevel === "minimal" ? "medium" : "high";
  const labels = [
    "Architectural Shell (Inpainted Room)",
    "Rugs, Wall Art & Shelving",
    "Primary Seating & Large Furniture",
    "Tables, Lighting, Plants & Decor",
  ];
  const prompt =
    "Decompose this interior room photograph into 4 separate full-canvas registered layers in back-to-front z-order. " +
    "CRITICAL ALIGNMENT RULE: every single layer MUST preserve the exact original canvas framing, aspect ratio, and empty transparent margins around every object so every element stays at its EXACT original pixel bounding box and scale — NEVER zoom in on, upscale, enlarge, crop, or re-center any individual piece of furniture: " +
    "(1) Layer 0: the clean, fully inpainted empty architectural shell (walls, floor, ceiling, windows, doors, baseboards) with all movable furniture, rugs, wall art, lighting fixtures, and decor completely removed, " +
    "(2) Layer 1: all floor rugs, carpets, curtains, wall-mounted artwork, mirrors, and wall shelving isolated at their exact original pixel position and scale on a transparent background, " +
    "(3) Layer 2: the primary seating and large furniture pieces (sofas, sectionals, armchairs, beds, media consoles, credenzas) isolated at their exact original pixel position and scale on a transparent background (preserving all empty transparent space around them), and " +
    "(4) Layer 3: all foreground coffee tables, side tables, floor/table lamps, potted plants, pillows, throws, books, and decor accents isolated at their exact original pixel position and scale on a transparent background.";

  const response = await ai.models.generateContent({
    model: MODELS.nano3,
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
          { text: prompt },
        ],
      },
    ],
    config: {
      thinkingConfig: { thinkingLevel: effectiveThinking },
      // Omit background:'transparent' so Layer 0 stays opaque, and omit aspectRatio so NB3 matches
      // the input image's exact pixel aspect ratio natively without forced aspect-snap drift.
      imageConfig: { imageSize: "2K" },
    },
  });

  const media = await allMediaFromResponse(response);
  if (!media.length) throw new Error("Nano Banana 3 returned no decomposed layers.");
  const rawLayers = media.map((m, i) => ({
    index: i,
    label: labels[i] || `Layer ${i}`,
    blob: m.blob,
    visible: true,
  }));
  return alignDecomposedLayers(blob, rawLayers);
}

// --- Pass 13: Promptable Dense Visual Perception (Metric Depth + Camera-Space 3D Normals) ---

// Generate a pixel-aligned lossless PNG perception map via Nano Banana 3.
// kind: 'depth' | 'normals'
// glassMode: 'first-surface' (treat windows/mirrors as solid architectural planes) | 'through-glass'
export async function generatePerceptionMap(
  blob,
  kind = "depth",
  { glassMode = "first-surface", thinkingLevel = "high", imageSize = "2K" } = {}
) {
  const { width, height } = await decodeDims(blob);
  const aspectRatio = nearestSupportedRatio(width, height);

  let prompt;
  if (kind === "depth") {
    const glassClause =
      glassMode === "through-glass"
        ? "For transparent surfaces like glass windows, ignore the glass and predict the metric depth of the scene visible behind them."
        : "For transparent or reflective surfaces like glass windows and mirrors, treat the glass or mirror as an opaque architectural plane and predict the depth of the glass surface itself, ignoring what is behind or reflected inside it.";
    prompt =
      "Produce a metric depth map of this interior room image aligned 1:1 with every pixel using a continuous rainbow gradient: " +
      "black at 0m, dark red at 0.38m, red at 0.80m, orange at 1.28m, yellow at 1.83m, yellow-green at 2.47m, green at 3.23m, " +
      "aquamarine at 4.14m, cyan at 5.28m, sky blue at 6.73m, blue at 8.71m, violet at 11.6m, magenta at 16.5m, pink at 27.4m, " +
      "pale pink at 50m, and white at infinity. Blend depth smoothly without original colors, textures, or shadows. " +
      "Treat framed artwork on walls as flat coplanar surfaces flush with the wall. " +
      glassClause;
  } else {
    const mirrorClause =
      glassMode === "through-glass"
        ? "In the case of mirrors, predict the 3D surface normals of the scene reflected inside them."
        : "In the case of mirrors or glass panes, predict the flat surface normal of the glass plane itself, treating it as a flat opaque architectural surface and ignoring reflections.";
    prompt =
      "Generate a camera-space 3D surface normal map aligned 1:1 with every pixel of this interior room image " +
      "(+x right, +y up, +z toward viewer; R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255): " +
      "camera-facing (+Z) is light blue (128, 128, 255), left-facing (-X) is pinkish red (255, 128, 128), " +
      "right-facing (+X) is teal (0, 128, 128), upward-facing (+Y) is light green (128, 255, 128), " +
      "downward-facing (-Y) is purple (128, 0, 128), tilted up+camera is pale cyan (128, 218, 218), " +
      "tilted left+camera is orchid pink (218, 128, 218), and tilted right+camera is medium blue (37, 128, 218), " +
      "blending smoothly across curves while stripping away all lighting, shadows, and textures. " +
      mirrorClause;
  }

  const response = await ai.models.generateContent({
    model: MODELS.nano3,
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: blob.type || "image/jpeg", data: await blobToBase64(blob) } },
          { text: prompt },
        ],
      },
    ],
    config: {
      thinkingConfig: { thinkingLevel },
      imageConfig: { aspectRatio, imageSize },
    },
  });
  return await firstImageFromResponse(response);
}

// --- helpers ---

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error("Failed to read image blob."));
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
  });
}

export function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
