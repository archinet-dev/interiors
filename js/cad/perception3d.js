// js/cad/perception3d.js — Zero-dependency Nano Banana 3 dense perception decoders & 3D/BIM exporters.
//
// Decodes Nano Banana 3 lossless PNG perception maps:
//  1. Steerable Monocular Metric Depth (16-stop continuous rainbow gradient, 0m → infinity)
//  2. Camera-Space 3D Surface Normals (+X right, +Y up, +Z toward viewer)
//
// Builds discontinuity-filtered metric 3D room geometry and exports:
//  - Wavefront .OBJ + .MTL (Blender, AutoCAD, SketchUp, Rhino)
//  - Binary glTF 2.0 .GLB (Blender, Quick Look, web/BIM viewers)
//  - Colored ASCII .PLY point cloud (Blender, Autodesk ReCap, CloudCompare)
//  - Self-contained Blender 4.x/5.x Python script (`build_room_in_blender.py`) with PBR materials,
//    calibrated architectural shell, camera match, and Revit/AutoCAD FBX/DXF/IFC export helpers.

// Exact 16-stop continuous rainbow metric depth legend from Google DeepMind's Nano Banana 3 docs.
const DEPTH_STOPS = [
  { r: 0, g: 0, b: 0, m: 0.0 }, // black 0m
  { r: 128, g: 0, b: 0, m: 0.38 }, // dark red 0.38m
  { r: 255, g: 0, b: 0, m: 0.80 }, // red 0.80m
  { r: 255, g: 128, b: 0, m: 1.28 }, // orange 1.28m
  { r: 255, g: 255, b: 0, m: 1.83 }, // yellow 1.83m
  { r: 128, g: 255, b: 0, m: 2.47 }, // yellow-green 2.47m
  { r: 0, g: 255, b: 0, m: 3.23 }, // green 3.23m
  { r: 0, g: 255, b: 128, m: 4.14 }, // aquamarine 4.14m
  { r: 0, g: 255, b: 255, m: 5.28 }, // cyan 5.28m
  { r: 0, g: 128, b: 255, m: 6.73 }, // sky blue 6.73m
  { r: 0, g: 0, b: 255, m: 8.71 }, // blue 8.71m
  { r: 128, g: 0, b: 255, m: 11.6 }, // violet 11.6m
  { r: 255, g: 0, b: 255, m: 16.5 }, // magenta 16.5m
  { r: 255, g: 105, b: 180, m: 27.4 }, // pink 27.4m
  { r: 255, g: 192, b: 203, m: 50.0 }, // pale pink 50m
  { r: 255, g: 255, b: 255, m: 65.0 }, // white infinity clamp
];

// Decode a single RGB pixel from a Nano Banana 3 rainbow metric depth PNG into meters.
// Projects onto each adjacent RGB polyline segment and picks the nearest color-space stop.
export function decodeRainbowDepthRgb(r, g, b) {
  let bestDist = Infinity;
  let bestMeters = 3.0;
  for (let i = 0; i < DEPTH_STOPS.length - 1; i++) {
    const a = DEPTH_STOPS[i];
    const c = DEPTH_STOPS[i + 1];
    const dr = c.r - a.r;
    const dg = c.g - a.g;
    const db = c.b - a.b;
    const len2 = dr * dr + dg * dg + db * db || 1;
    let t = ((r - a.r) * dr + (g - a.g) * dg + (b - a.b) * db) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const pr = a.r + dr * t - r;
    const pg = a.g + dg * t - g;
    const pb = a.b + db * t - b;
    const dist = pr * pr + pg * pg + pb * pb;
    if (dist < bestDist) {
      bestDist = dist;
      bestMeters = a.m + (c.m - a.m) * t;
    }
  }
  return bestMeters;
}

// Decode a single RGB pixel from a Nano Banana 3 camera-space 3D normal PNG into a unit [nx, ny, nz].
// Official NB3 convention: R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255.
export function decodeNormalRgb(r, g, b) {
  const vx = -((r / 255) * 2 - 1);
  const vy = (g / 255) * 2 - 1;
  const vz = (b / 255) * 2 - 1;
  const len = Math.hypot(vx, vy, vz) || 1;
  return [vx / len, vy / len, vz / len];
}

// Decode full RGBA ImageData buffers into Float32Arrays for 3D mesh/WebGL construction.
export function decodePerceptionBuffers(depthRgba, normalRgba, width, height) {
  const count = width * height;
  const depthMeters = new Float32Array(count);
  const normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    depthMeters[i] = decodeRainbowDepthRgb(depthRgba[o], depthRgba[o + 1], depthRgba[o + 2]);
    if (normalRgba) {
      const [nx, ny, nz] = decodeNormalRgb(normalRgba[o], normalRgba[o + 1], normalRgba[o + 2]);
      normals[i * 3] = nx;
      normals[i * 3 + 1] = ny;
      normals[i * 3 + 2] = nz;
    } else {
      normals[i * 3 + 2] = 1;
    }
  }
  return { depthMeters, normals };
}

// Back-project depth + normals + albedo into a metric 3D triangle mesh (right-handed Y-up, -Z forward).
// Drops triangles across steep depth discontinuities (> maxRelJump) to eliminate "flying pixels".
export function buildDisplacedMesh({
  width,
  height,
  depthMeters,
  normals,
  albedoRgba,
  fovDeg = 60,
  scaleFactor = 1.0,
  maxRelJump = 0.14,
}) {
  const count = width * height;
  const positions = new Float32Array(count * 3);
  const outNormals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const colors = new Float32Array(count * 3);

  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const fy = (height / 2) / Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const fx = fy;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const z = Math.max(0.2, Math.min(40.0, (depthMeters[i] || 3.0) * scaleFactor));
      const X = ((x - cx) * z) / fx;
      const Y = (-(y - cy) * z) / fy;
      const Z = -z;

      positions[i * 3] = X;
      positions[i * 3 + 1] = Y;
      positions[i * 3 + 2] = Z;

      if (X < minX) minX = X;
      if (Y < minY) minY = Y;
      if (Z < minZ) minZ = Z;
      if (X > maxX) maxX = X;
      if (Y > maxY) maxY = Y;
      if (Z > maxZ) maxZ = Z;

      outNormals[i * 3] = normals ? normals[i * 3] : 0;
      outNormals[i * 3 + 1] = normals ? normals[i * 3 + 1] : 0;
      outNormals[i * 3 + 2] = normals ? normals[i * 3 + 2] : 1;

      uvs[i * 2] = width > 1 ? x / (width - 1) : 0;
      uvs[i * 2 + 1] = height > 1 ? 1 - y / (height - 1) : 0;

      const o = i * 4;
      colors[i * 3] = (albedoRgba?.[o] ?? 200) / 255;
      colors[i * 3 + 1] = (albedoRgba?.[o + 1] ?? 200) / 255;
      colors[i * 3 + 2] = (albedoRgba?.[o + 2] ?? 200) / 255;
    }
  }

  // Triangulate quads while culling stretched discontinuity edges.
  const idxList = [];
  const edgeOk = (a, b) => {
    const za = -positions[a * 3 + 2];
    const zb = -positions[b * 3 + 2];
    return Math.abs(za - zb) / Math.max(za, zb, 0.001) <= maxRelJump;
  };
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const a = y * width + x;
      const b = a + 1;
      const c = a + width;
      const d = c + 1;
      if (edgeOk(a, b) && edgeOk(a, c) && edgeOk(b, c)) idxList.push(a, c, b);
      if (edgeOk(b, d) && edgeOk(c, d) && edgeOk(b, c)) idxList.push(b, c, d);
    }
  }

  return {
    width,
    height,
    positions,
    normals: outNormals,
    uvs,
    colors,
    indices: new Uint32Array(idxList),
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
}

// Export Wavefront .OBJ text (metric meters, Y-up).
export function meshToObj(mesh, { mtlName = "room_3d.mtl", objectName = "RoomMakeoverMesh" } = {}) {
  const lines = [
    "# Space Makeover Visualizer — Metric 3D Room Mesh (Nano Banana 3 Depth + Normals)",
    "# Units: meters | Up: +Y | Compatible with Blender, AutoCAD, Revit (via Blender FBX/IFC)",
    `mtllib ${mtlName}`,
    `o ${objectName}`,
  ];
  const n = mesh.positions.length / 3;
  for (let i = 0; i < n; i++) {
    lines.push(
      `v ${mesh.positions[i * 3].toFixed(4)} ${mesh.positions[i * 3 + 1].toFixed(4)} ${mesh.positions[i * 3 + 2].toFixed(4)}`
    );
  }
  for (let i = 0; i < n; i++) {
    lines.push(`vt ${mesh.uvs[i * 2].toFixed(4)} ${mesh.uvs[i * 2 + 1].toFixed(4)}`);
  }
  for (let i = 0; i < n; i++) {
    lines.push(
      `vn ${mesh.normals[i * 3].toFixed(4)} ${mesh.normals[i * 3 + 1].toFixed(4)} ${mesh.normals[i * 3 + 2].toFixed(4)}`
    );
  }
  lines.push("usemtl room_material", "s 1");
  const idx = mesh.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] + 1;
    const b = idx[i + 1] + 1;
    const c = idx[i + 2] + 1;
    lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
  }
  return lines.join("\n") + "\n";
}

// Export Wavefront .MTL material companion file.
export function meshToMtl({ textureName = "room_albedo.png", normalMapName = "room_normals.png" } = {}) {
  return [
    "# Space Makeover Visualizer Material",
    "newmtl room_material",
    "Ka 0.15 0.15 0.15",
    "Kd 1.00 1.00 1.00",
    "Ks 0.15 0.15 0.15",
    "Ns 40.0",
    "d 1.0",
    "illum 2",
    `map_Kd ${textureName}`,
    `map_Bump -bm 1.0 ${normalMapName}`,
    "",
  ].join("\n");
}

// Export colored metric 3D point cloud as ASCII .PLY (Blender, Autodesk ReCap, CloudCompare).
export function meshToPly(mesh) {
  const n = mesh.positions.length / 3;
  const header = [
    "ply",
    "format ascii 1.0",
    "comment Generated by Space Makeover Visualizer (Nano Banana 3 metric depth + 3D normals)",
    `element vertex ${n}`,
    "property float x",
    "property float y",
    "property float z",
    "property float nx",
    "property float ny",
    "property float nz",
    "property uchar red",
    "property uchar green",
    "property uchar blue",
    "end_header",
  ];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const r = Math.max(0, Math.min(255, Math.round(mesh.colors[i * 3] * 255)));
    const g = Math.max(0, Math.min(255, Math.round(mesh.colors[i * 3 + 1] * 255)));
    const b = Math.max(0, Math.min(255, Math.round(mesh.colors[i * 3 + 2] * 255)));
    rows.push(
      `${mesh.positions[i * 3].toFixed(4)} ${mesh.positions[i * 3 + 1].toFixed(4)} ${mesh.positions[i * 3 + 2].toFixed(4)} ${mesh.normals[i * 3].toFixed(4)} ${mesh.normals[i * 3 + 1].toFixed(4)} ${mesh.normals[i * 3 + 2].toFixed(4)} ${r} ${g} ${b}`
    );
  }
  return header.join("\n") + "\n" + rows.join("\n") + "\n";
}

// Export standards-compliant binary glTF 2.0 (.glb) with positions, normals, and either an
// embedded PNG albedo texture (with top-left glTF UVs, omitting COLOR_0 to prevent albedo²
// double-darkening) or linear-RGB vertex colors when untextured. Zero dependencies!
export function meshToGlb(mesh, albedoPngBytes = null) {
  const hasTex = Boolean(albedoPngBytes?.byteLength);
  const vCount = mesh.positions.length / 3;

  // glTF 2.0 defines UV origin (0,0) at top-left, opposite of OBJ's bottom-left — flip V.
  const gltfUvs = new Float32Array(mesh.uvs.length);
  for (let i = 0; i < mesh.uvs.length; i += 2) {
    gltfUvs[i] = mesh.uvs[i];
    gltfUvs[i + 1] = 1 - mesh.uvs[i + 1];
  }
  // Convert sRGB vertex colors to linear space for untextured glTF rendering.
  const linearCols = new Float32Array(mesh.colors.length);
  for (let i = 0; i < mesh.colors.length; i++) {
    const c = mesh.colors[i];
    linearCols[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }

  const posBytes = new Uint8Array(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength);
  const normBytes = new Uint8Array(mesh.normals.buffer, mesh.normals.byteOffset, mesh.normals.byteLength);
  const uvBytes = new Uint8Array(gltfUvs.buffer, gltfUvs.byteOffset, gltfUvs.byteLength);
  const colBytes = new Uint8Array(linearCols.buffer, linearCols.byteOffset, linearCols.byteLength);
  const hasIdx = mesh.indices.length > 0;
  const idxBytes = hasIdx
    ? new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength)
    : null;

  const chunks = [posBytes, normBytes, uvBytes];
  if (!hasTex) chunks.push(colBytes);
  if (hasIdx) chunks.push(idxBytes);
  if (hasTex) chunks.push(albedoPngBytes);

  const offsets = [];
  let binLen = 0;
  for (const c of chunks) {
    while (binLen % 4 !== 0) binLen++;
    offsets.push(binLen);
    binLen += c.byteLength;
  }
  while (binLen % 4 !== 0) binLen++;

  const binBuf = new Uint8Array(binLen);
  chunks.forEach((c, idx) => binBuf.set(c, offsets[idx]));

  const bufferViews = [
    { buffer: 0, byteOffset: offsets[0], byteLength: posBytes.byteLength, target: 34962 },
    { buffer: 0, byteOffset: offsets[1], byteLength: normBytes.byteLength, target: 34962 },
    { buffer: 0, byteOffset: offsets[2], byteLength: uvBytes.byteLength, target: 34962 },
  ];
  const accessors = [
    {
      bufferView: 0,
      componentType: 5126,
      count: vCount,
      type: "VEC3",
      min: mesh.bounds.min,
      max: mesh.bounds.max,
    },
    { bufferView: 1, componentType: 5126, count: vCount, type: "VEC3" },
    { bufferView: 2, componentType: 5126, count: vCount, type: "VEC2" },
  ];
  const attributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 };
  let chunkCursor = 3;

  if (!hasTex) {
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offsets[chunkCursor++], byteLength: colBytes.byteLength, target: 34962 });
    const accIdx = accessors.length;
    accessors.push({ bufferView: bvIdx, componentType: 5126, count: vCount, type: "VEC3" });
    attributes.COLOR_0 = accIdx;
  }

  let indicesAccessor;
  if (hasIdx) {
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offsets[chunkCursor++], byteLength: idxBytes.byteLength, target: 34963 });
    indicesAccessor = accessors.length;
    accessors.push({ bufferView: bvIdx, componentType: 5125, count: mesh.indices.length, type: "SCALAR" });
  }

  let imgBvIdx;
  if (hasTex) {
    imgBvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: offsets[chunkCursor++], byteLength: albedoPngBytes.byteLength });
  }

  const primitive = hasIdx
    ? { attributes, indices: indicesAccessor, material: 0 }
    : { attributes, mode: 0, material: 0 };

  const gltf = {
    asset: { version: "2.0", generator: "Space Makeover Visualizer (Nano Banana 3)" },
    scene: 0,
    scenes: [{ name: "RoomMakeover", nodes: [0] }],
    nodes: [{ name: "RoomMesh", mesh: 0 }],
    meshes: [{ name: "RoomMesh", primitives: [primitive] }],
    materials: [
      {
        name: "RoomMaterial",
        doubleSided: true,
        pbrMetallicRoughness: hasTex
          ? { baseColorTexture: { index: 0 }, metallicFactor: 0.05, roughnessFactor: 0.78 }
          : { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.05, roughnessFactor: 0.78 },
      },
    ],
    buffers: [{ byteLength: binLen }],
    bufferViews,
    accessors,
  };

  if (hasTex) {
    gltf.images = [{ bufferView: imgBvIdx, mimeType: "image/png" }];
    gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
    gltf.textures = [{ sampler: 0, source: 0 }];
  }

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonLen = jsonRaw.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonLen + 8 + binLen;

  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  // GLB Header: magic "glTF", version 2, total byteLength
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  // Chunk 0: JSON (0x4E4F534A)
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonRaw, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + jsonRaw.byteLength + i] = 0x20;
  // Chunk 1: BIN (0x004E4942)
  const binHeaderOffset = 20 + jsonLen;
  dv.setUint32(binHeaderOffset, binLen, true);
  dv.setUint32(binHeaderOffset + 4, 0x004e4942, true);
  out.set(binBuf, binHeaderOffset + 8);

  return out;
}

// Generate a self-contained Blender 4.x/5.x Python script that imports the metric 3D room, wires
// PBR Albedo + Nano Banana 3 Normal Map shaders, matches the camera & architectural room bounds,
// and exposes one-click export functions for Revit (.fbx / .ifc via Bonsai) and AutoCAD (.dxf / .obj).
export function generateBlenderScript({
  ceilingHeightMeters = 2.7,
  fovDeg = 60,
  objFile = "room_3d.obj",
  albedoFile = "room_albedo.png",
  depthFile = "room_depth.png",
  normalFile = "room_normals.png",
} = {}) {
  return `"""
Space Makeover Visualizer — Blender 4.x / 5.x Architectural Import & Revit/AutoCAD Export Script
Generated from Gemini Nano Banana 3 (Metric Depth + Camera-Space 3D Normals + Albedo)

USAGE:
  1. Place ${objFile}, ${albedoFile}, ${depthFile}, and ${normalFile} in the same folder as this script.
  2. Open Blender -> Scripting workspace -> Open this script -> Run Script (Alt+P).
     Or run headless:  blender --background --python build_room_in_blender.py
  3. Call export_for_revit_and_autocad() (or uncomment at bottom) to export .fbx / .dxf / .ifc for
     Autodesk Revit and AutoCAD.
"""

import math
import os
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()
OBJ_PATH = os.path.join(SCRIPT_DIR, "${objFile}")
ALBEDO_PATH = os.path.join(SCRIPT_DIR, "${albedoFile}")
DEPTH_PATH = os.path.join(SCRIPT_DIR, "${depthFile}")
NORMAL_PATH = os.path.join(SCRIPT_DIR, "${normalFile}")
CEILING_HEIGHT_M = ${Number(ceilingHeightMeters).toFixed(2)}
CAMERA_FOV_DEG = ${Number(fovDeg).toFixed(1)}


def setup_architectural_scene():
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.unit_settings.length_unit = "METERS"
    # Remove default cube if untouched
    if "Cube" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["Cube"], do_unlink=True)


def import_room_mesh():
    if os.path.exists(OBJ_PATH):
        bpy.ops.wm.obj_import(filepath=OBJ_PATH, forward_axis="NEGATIVE_Z", up_axis="Y")
        obj = bpy.context.selected_objects[0]
        obj.name = "RoomMakeover_3D"
        return obj
    # Fallback: create a metric plane ready for depth displacement if .obj is absent
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=128, y_subdivisions=96, size=4.0)
    obj = bpy.context.active_object
    obj.name = "RoomMakeover_3D"
    return obj


def build_pbr_material(obj):
    mat = bpy.data.materials.new(name="RoomMakeover_PBR")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.label = "Principled BSDF"
    bsdf.inputs["Roughness"].default_value = 0.72
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if os.path.exists(ALBEDO_PATH):
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(ALBEDO_PATH)
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    # Note: room_3d.obj already embeds the decoded Nano Banana 3 camera-space vertex normals (vn).
    # room_normals.png is loaded below as an unconnected reference image (it uses camera-space
    # R=(1-nx)/2 encoding rather than Blender's tangent-space normal map convention).
    if os.path.exists(NORMAL_PATH):
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.label = "NB3 Camera-Space Normals (Reference)"
        ntex.image = bpy.data.images.load(NORMAL_PATH)
        ntex.image.colorspace_settings.name = "Non-Color"

    obj.data.materials.clear()
    obj.data.materials.append(mat)


def create_matched_camera():
    cam_data = bpy.data.cameras.new("RoomCamera")
    cam_data.lens_unit = "FOV"
    cam_data.angle = math.radians(CAMERA_FOV_DEG)
    cam_obj = bpy.data.objects.new("RoomCamera", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, 0.0, 0.0)
    # Blender camera looks down -Z with +Y up when rotated +90 deg on X from default
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    bpy.context.scene.camera = cam_obj
    return cam_obj


def add_architectural_reference_shell(room_obj):
    """Create a Floor & Ceiling reference guide collection aligned to calibrated height."""
    coll = bpy.data.collections.new("Architectural_Guides")
    bpy.context.scene.collection.children.link(coll)
    zs = [v.co.z for v in room_obj.data.vertices] or [0.0]
    ys = [v.co.y for v in room_obj.data.vertices] or [3.0]
    xs = [v.co.x for v in room_obj.data.vertices] or [-2.0, 2.0]
    floor_z = min(zs)
    cx = (min(xs) + max(xs)) / 2.0
    cy = (min(ys) + max(ys)) / 2.0
    width = max(1.0, max(xs) - min(xs))
    depth = max(1.0, max(ys) - min(ys))

    def move_to_guides(guide_obj):
        for c in list(guide_obj.users_collection):
            c.objects.unlink(guide_obj)
        coll.objects.link(guide_obj)

    bpy.ops.mesh.primitive_plane_add(size=1.0, location=(cx, cy, floor_z))
    floor = bpy.context.active_object
    floor.name = "Guide_Floor_Datum"
    floor.scale = (width, depth, 1.0)
    floor.display_type = "WIRE"
    move_to_guides(floor)

    bpy.ops.mesh.primitive_plane_add(size=1.0, location=(cx, cy, floor_z + CEILING_HEIGHT_M))
    ceil = bpy.context.active_object
    ceil.name = f"Guide_Ceiling_{CEILING_HEIGHT_M:.2f}m"
    ceil.scale = (width, depth, 1.0)
    ceil.display_type = "WIRE"
    move_to_guides(ceil)


def export_for_revit_and_autocad(output_dir=SCRIPT_DIR):
    """Export FBX (Revit / Navisworks / 3ds Max), DXF (AutoCAD if io_export_dxf enabled), and IFC (Bonsai)."""
    fbx_path = os.path.join(output_dir, "room_for_revit.fbx")
    bpy.ops.export_scene.fbx(
        filepath=fbx_path,
        use_selection=False,
        apply_unit_scale=True,
        apply_scale_options="FBX_SCALE_UNITS",
        axis_forward="-Z",
        axis_up="Y",
        path_mode="COPY",
        embed_textures=True,
    )
    print(f"[SpaceMakeover] Exported Revit/BIM FBX -> {fbx_path}")

    dxf_path = os.path.join(output_dir, "room_for_autocad.dxf")
    if hasattr(bpy.ops.export, "dxf"):
        bpy.ops.export.dxf(filepath=dxf_path)
        print(f"[SpaceMakeover] Exported AutoCAD DXF -> {dxf_path}")
    else:
        print("[SpaceMakeover] Tip: Enable 'Import-Export: Export AutoCAD DXF' add-on to also write .dxf from Blender.")

    ifc_path = os.path.join(output_dir, "room_for_revit.ifc")
    if hasattr(bpy.ops, "bim") and hasattr(bpy.ops.bim, "save_project"):
        bpy.ops.bim.save_project(filepath=ifc_path)
        print(f"[SpaceMakeover] Exported BIM IFC -> {ifc_path}")


if __name__ == "__main__":
    setup_architectural_scene()
    room = import_room_mesh()
    build_pbr_material(room)
    create_matched_camera()
    add_architectural_reference_shell(room)
    print("[SpaceMakeover] Room imported into Blender in metric meters. Run export_for_revit_and_autocad() when ready.")
`;
}
