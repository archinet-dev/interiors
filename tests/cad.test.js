// tests/cad.test.js — Unit tests for zero-dep CAD/BIM/3D modules (Passes 12 & 13).
// Run with: bun test tests/cad.test.js

import { describe, test, expect } from "bun:test";
import { svgToDxf } from "../js/cad/svgToDxf.js";
import {
  decodeRainbowDepthRgb,
  decodeNormalRgb,
  buildDisplacedMesh,
  meshToObj,
  meshToMtl,
  meshToPly,
  meshToGlb,
  generateBlenderScript,
} from "../js/cad/perception3d.js";

describe("Pass 12: SVG to AutoCAD DXF converter (svgToDxf)", () => {
  const sampleSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">
      <g id="walls">
        <rect x="40" y="40" width="720" height="520" stroke="#000" fill="none" />
        <line x1="40" y1="300" x2="400" y2="300" stroke="#000" />
      </g>
      <g id="furniture">
        <circle cx="200" cy="180" r="40" />
        <polygon points="500,100 650,100 650,220 500,220" />
        <path d="M 100 420 L 260 420 Q 300 420 300 460 L 300 520 Z" />
      </g>
      <g id="annotations">
        <text x="200" y="180" font-size="18">LIVING ROOM</text>
      </g>
    </svg>
  `;

  test("produces valid DXF header, LAYER table, ENTITIES, and EOF", () => {
    const dxf = svgToDxf(sampleSvg, { widthMeters: 6.0, units: "meters" });
    expect(dxf).toContain("SECTION\n2\nHEADER");
    expect(dxf).toContain("SECTION\n2\nTABLES");
    expect(dxf).toContain("LAYER");
    expect(dxf).toContain("WALLS");
    expect(dxf).toContain("FURNITURE");
    expect(dxf).toContain("ANNOTATIONS");
    expect(dxf).toContain("SECTION\n2\nENTITIES");
    expect(dxf.trim().endsWith("EOF")).toBe(true);
  });

  test("converts rect, line, circle, polygon, path, and text into DXF entities scaled to meters", () => {
    const dxf = svgToDxf(sampleSvg, { widthMeters: 8.0, units: "meters" });
    // 800px viewBox mapped to 8.0m => 0.01 m/px; circle r=40px => 0.40m
    expect(dxf).toContain("LINE\n");
    expect(dxf).toContain("CIRCLE\n");
    expect(dxf).toContain("POLYLINE\n");
    expect(dxf).toContain("VERTEX\n");
    expect(dxf).toContain("SEQEND\n");
    expect(dxf).toContain("TEXT\n");
    expect(dxf).toContain("LIVING ROOM");
    expect(dxf).toContain("\n40\n0.4000\n");
  });

  test("only creates layers from <g> groups and parses compact SVG arc flags", () => {
    const tricky = `<svg viewBox="0 0 100 100"><g id="walls"><path id="path_99" d="M10,10 A20,20 0 0150,50 Z"/></g></svg>`;
    const dxf = svgToDxf(tricky, { widthMeters: 4.0, units: "meters" });
    expect(dxf).toContain("WALLS");
    expect(dxf).not.toContain("PATH_99");
  });

  test("flips SVG Y-down coordinates into CAD Y-up coordinates and respects feet conversion", () => {
    const simple = `<svg viewBox="0 0 100 100"><line x1="0" y1="0" x2="100" y2="100"/></svg>`;
    const dxfFeet = svgToDxf(simple, { widthMeters: 3.048, units: "feet" }); // 3.048 m = 10.0 ft
    // Start point (0,0) in SVG -> (0, 10) in CAD Y-up; end (100,100) -> (10, 0)
    expect(dxfFeet).toContain("10.0000");
    expect(dxfFeet).toContain("$INSUNITS\n70\n2\n"); // 2 = Feet in DXF spec
  });
});

describe("Pass 13: Nano Banana 3 dense perception decoders & 3D/Blender exporters", () => {
  test("decodeRainbowDepthRgb maps rainbow palette stops back to metric depth in meters", () => {
    expect(decodeRainbowDepthRgb(0, 0, 0)).toBeLessThan(0.15); // black ~ 0m
    const redDepth = decodeRainbowDepthRgb(255, 0, 0); // red ~ 0.80m
    expect(redDepth).toBeGreaterThan(0.5);
    expect(redDepth).toBeLessThan(1.2);
    const greenDepth = decodeRainbowDepthRgb(0, 255, 0); // green ~ 3.23m
    expect(greenDepth).toBeGreaterThan(2.5);
    expect(greenDepth).toBeLessThan(4.2);
    const blueDepth = decodeRainbowDepthRgb(0, 0, 255); // blue ~ 8.71m
    expect(blueDepth).toBeGreaterThan(6.5);
    expect(blueDepth).toBeLessThan(11.0);
    // Monotonicity across key interior stops
    expect(redDepth).toBeLessThan(greenDepth);
    expect(greenDepth).toBeLessThan(blueDepth);
  });

  test("decodeNormalRgb decodes NB3 camera-space convention (+X right, +Y up, +Z toward viewer)", () => {
    // Camera-facing (+Z): (128, 128, 255) -> (0, 0, +1)
    const cam = decodeNormalRgb(128, 128, 255);
    expect(Math.abs(cam[0])).toBeLessThan(0.05);
    expect(Math.abs(cam[1])).toBeLessThan(0.05);
    expect(cam[2]).toBeGreaterThan(0.95);
    // Upward-facing (+Y): (128, 255, 128) -> (0, +1, 0)
    const up = decodeNormalRgb(128, 255, 128);
    expect(up[1]).toBeGreaterThan(0.95);
    // Left-facing (-X): R=(1-nx)/2*255 -> nx=-1 => R=255 -> (255, 128, 128)
    const left = decodeNormalRgb(255, 128, 128);
    expect(left[0]).toBeLessThan(-0.95);
    // Right-facing (+X): nx=+1 => R=0 -> (0, 128, 128)
    const right = decodeNormalRgb(0, 128, 128);
    expect(right[0]).toBeGreaterThan(0.95);
  });

  test("buildDisplacedMesh + OBJ/MTL/PLY/GLB/Blender exporters produce valid geometry", () => {
    const W = 8;
    const H = 6;
    const depthMeters = new Float32Array(W * H).fill(3.0);
    const normals = new Float32Array(W * H * 3);
    const albedoRgba = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      normals[i * 3 + 2] = 1;
      albedoRgba[i * 4] = 200;
      albedoRgba[i * 4 + 1] = 180;
      albedoRgba[i * 4 + 2] = 160;
      albedoRgba[i * 4 + 3] = 255;
    }

    const mesh = buildDisplacedMesh({
      width: W,
      height: H,
      depthMeters,
      normals,
      albedoRgba,
      fovDeg: 60,
      scaleFactor: 1.0,
    });
    expect(mesh.positions.length).toBe(W * H * 3);
    expect(mesh.indices.length).toBeGreaterThan(0);

    const obj = meshToObj(mesh, { mtlName: "room.mtl" });
    expect(obj).toContain("mtllib room.mtl");
    expect(obj).toContain("v ");
    expect(obj).toContain("vn ");
    expect(obj).toContain("vt ");
    expect(obj).toContain("f ");

    const mtl = meshToMtl({ textureName: "room_albedo.png", normalMapName: "room_normals.png" });
    expect(mtl).toContain("newmtl room_material");
    expect(mtl).toContain("map_Kd room_albedo.png");

    const ply = meshToPly(mesh);
    expect(ply).toContain("ply\nformat ascii 1.0");
    expect(ply).toContain(`element vertex ${W * H}`);

    const glb = meshToGlb(mesh);
    expect(glb).toBeInstanceOf(Uint8Array);
    // glTF 2.0 binary magic: 0x46546C67 ("glTF"), version 2
    const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    expect(dv.getUint32(0, true)).toBe(0x46546c67);
    expect(dv.getUint32(4, true)).toBe(2);
    expect(dv.getUint32(8, true)).toBe(glb.byteLength);

    const py = generateBlenderScript({
      ceilingHeightMeters: 2.7,
      fovDeg: 60,
      objFile: "room_3d.obj",
      albedoFile: "room_albedo.png",
      depthFile: "room_depth.png",
      normalFile: "room_normals.png",
    });
    expect(py).toContain("import bpy");
    expect(py).toContain("room_3d.obj");
    expect(py).toContain("Principled BSDF");
    expect(py).toContain("export_for_revit_and_autocad");
    expect(py).toContain(".fbx");
    expect(py).toContain(".dxf");
  });
});
