# Pass 13 — 3D Perception (Metric Depth + 3D Normals) & Blender / Revit / AutoCAD Export Pack

**Goal:** Leverage Nano Banana 3's **Promptable Dense Visual Perception** (steerable monocular metric depth + camera-space 3D surface normals) to inspect rooms in interactive 3D right in the browser and export metric-scaled geometry + a self-contained Blender Python kit ready for **Blender → Revit (`.fbx`/`.ifc`) & AutoCAD (`.dxf`/`.obj`)**.

## 1. Acceptance Criteria

- [x] **3D & Blender** tab offers glass/mirror steering (**Solid Glass/Mirrors** for architectural walls vs. **Through-Glass Depth**) and generates pixel-aligned lossless PNG **Metric Depth** and **Camera-Space 3D Surface Normals** in parallel via `gemini-nano-banana-3`.
- [x] Custom element `<room-3d-viewer>` (Shadow DOM, zero external libraries) provides 4 real-time modes:
  - **💡 Relight:** interactive 3D point-light relighting with specular sheen driven by the decoded metric depth + surface normals G-buffer
  - **🧊 3D Orbit:** drag-to-orbit / wheel-to-zoom z-buffered 3D point cloud in metric space
  - **📏 Metric Depth:** rainbow depth map with live cursor distance readout in meters & feet
  - **🧭 3D Normals:** camera-space 3D surface normals map
- [x] Discontinuity filtering (`maxRelJump = 0.14`) culls flying-pixel triangles across depth edges before mesh export.
- [x] One-click zero-dep downloads:
  - **🧊 Full Blender → Revit/CAD Kit** (`build_room_in_blender.py` + `room_3d.obj` + `room_3d.mtl` + `room_albedo.png` + `room_depth.png` + `room_normals.png`)
  - **🐍 Blender `.py`**, **`.glb` (binary glTF 2.0 with embedded PNG albedo)**, **`.obj` + `.mtl`**, **`.ply` colored point cloud**, plus raw **Depth PNG** and **Normals PNG**
- [x] Generated `build_room_in_blender.py` configures Blender Metric units, imports `room_3d.obj`, wires a **Principled BSDF** PBR material (Albedo + Non-Color Normal Map), matches camera FOV, adds calibrated Floor & Ceiling architectural datum guides, and provides `export_for_revit_and_autocad()` (`.fbx`, `.dxf`, and Bonsai `.ifc`).
- [x] Unit-tested (`tests/cad.test.js`): 3/3 3D perception & exporter tests pass (16-stop rainbow depth decoder, camera-space normal decoder, OBJ/MTL/PLY/GLB header + Blender script validation).

## 2. Risk Register

| Risk | Mitigation | Outcome |
|------|------------|---------|
| R1: Anti-aliased depth edges create "flying pixels" in exported meshes | Discontinuity triangle culling (`edgeOk` relative jump threshold 14%) in `buildDisplacedMesh()` | Clean architectural surfaces |
| R2: Binary `.glb` alignment / chunk padding bugs break Blender / Quick Look import | Strict 4-byte padding on JSON (`0x20`) and BIN (`0x00`) chunks; verified magic/version/length in unit tests | Valid glTF 2.0 GLB |
| R3: WebGL context loss on mobile/repeated dialog opens | Software z-buffered canvas renderer at 360px interactive grid (~60fps, zero context-loss risk) | Smooth across browsers |

## 3. File Manifest

| File | Change | Why |
|------|--------|-----|
| `js/cad/perception3d.js` | added | Rainbow metric depth & 3D normal decoders, discontinuity-filtered mesh builder, OBJ/MTL/PLY/GLB exporters, Blender `.py` generator |
| `js/components/room-3d-viewer.js` | added | `<room-3d-viewer>` custom element (3D G-buffer Relight, 3D Orbit, Depth readout, Normals) |
| `js/apiClient.js` | modified | `generatePerceptionMap(blob, "depth" | "normals", opts)` |
| `js/actions/studio.js`, `js/studio.js`, `js/state.js` | modified | `run3dPerception()`, `export3dAsset()`, `studio3d` state & UI controls |
| `index.html`, `styles.css`, `js/main.js`, `sw.js` | modified | 3D & Blender tab markup, `<room-3d-viewer>` registration, service worker shell v13 |
| `tests/cad.test.js` | added | Unit tests for depth/normal decoding and all 3D/Blender export formats |
