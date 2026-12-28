import test from 'node:test';
import assert from 'node:assert/strict';

import { parseGLB, parseOBJ, meshFromRaw, clipMesh, earClip } from '../assets/meshtools.js';
import { toGLB, toOBJ } from '../assets/exporters.js';
import { reconstruct, meshStats, transformMesh } from '../assets/reconstruct.js';
import { makeCircleImage, makeToyImage } from './fixtures.mjs';

function makeCube(size = 2) {
  const half = size / 2;
  const positions = [];
  for (const z of [-half, half]) {
    for (const y of [-half, half]) {
      for (const x of [-half, half]) positions.push(x, y, z);
    }
  }
  // vertex order: 0 (-,-,-) 1 (+,-,-) 2 (-,+,-) 3 (+,+,-) 4 (-,-,+) 5 (+,-,+) 6 (-,+,+) 7 (+,+,+)
  const faces = [
    [0, 2, 1], [1, 2, 3],       // bottom (z-)
    [4, 5, 6], [5, 7, 6],       // top (z+)
    [0, 1, 4], [1, 5, 4],       // front (y-)
    [2, 6, 3], [3, 6, 7],       // back (y+)
    [0, 4, 2], [2, 4, 6],       // left (x-)
    [1, 3, 5], [3, 7, 5]        // right (x+)
  ];
  return {
    positions: Float32Array.from(positions),
    colors: new Float32Array(24).fill(0.5),
    indices: Uint32Array.from(faces.flat()),
    normals: new Float32Array(24),
    stats: { vertices: 8, triangles: 12, boundaryEdges: 0 }
  };
}

test('a cube is closed to begin with', () => {
  const stats = meshStats(makeCube());
  assert.equal(stats.watertight, true);
  assert.equal(stats.openEdges, 0);
});

test('clipping a cube at its middle keeps it closed', () => {
  const clipped = clipMesh(makeCube(), { axis: 2, position: 0, keep: 'below' });
  const stats = meshStats(clipped);
  assert.equal(stats.watertight, true, 'open edges: ' + stats.openEdges + ', non manifold: ' + stats.nonManifoldEdges);
  assert.ok(Math.abs(stats.size.z - 1) < 1e-5, 'height ' + stats.size.z);
  assert.ok(Math.abs(stats.min.z + 1) < 1e-5);
  assert.ok(stats.triangles >= 12, 'triangles ' + stats.triangles);
});

test('clipping the other way keeps the top half', () => {
  const clipped = clipMesh(makeCube(), { axis: 2, position: 0, keep: 'above' });
  const stats = meshStats(clipped);
  assert.equal(stats.watertight, true);
  assert.ok(Math.abs(stats.max.z - 1) < 1e-5);
  assert.ok(Math.abs(stats.min.z) < 1e-5);
});

test('a plane above the cube changes nothing', () => {
  const clipped = clipMesh(makeCube(), { axis: 2, position: 5, keep: 'below' });
  const stats = meshStats(clipped);
  assert.equal(stats.watertight, true);
  assert.ok(Math.abs(stats.size.z - 2) < 1e-5);
});

test('a plane below the cube removes everything', () => {
  const clipped = clipMesh(makeCube(), { axis: 2, position: -5, keep: 'below' });
  assert.equal(clipped.indices.length, 0);
});

test('clipping a reconstruction stays closed', () => {
  const result = reconstruct(makeCircleImage(48, 16), { maxSize: 48 });
  const clipped = clipMesh(result.mesh, { axis: 2, position: 2, keep: 'below' });
  const stats = meshStats(clipped);
  assert.equal(stats.watertight, true, 'open edges: ' + stats.openEdges);
  assert.ok(stats.max.z <= 2 + 1e-4, 'the top is cut at the plane, got ' + stats.max.z);
});

test('ear clipping turns a square into two triangles', () => {
  const faces = earClip([[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.equal(faces.length, 2);
});

test('ear clipping handles a concave polygon', () => {
  const faces = earClip([[0, 0], [2, 0], [2, 2], [1, 1], [0, 2]]);
  assert.equal(faces.length, 3);
});

test('a GLB exported by this project can be read back', () => {
  const result = reconstruct(makeCircleImage(40, 12), { maxSize: 40 });
  const buffer = toGLB(result.mesh, { name: 'circle' });
  const raw = parseGLB(buffer);
  assert.equal(raw.positions.length, result.mesh.positions.length);
  assert.equal(raw.indices.length, result.mesh.indices.length);
  assert.ok(Math.abs(raw.positions[0] - result.mesh.positions[0]) < 1e-5);
  assert.ok(Math.abs(raw.colors[0] - result.mesh.colors[0]) < 1e-5);
  const mesh = meshFromRaw(raw);
  const stats = meshStats(mesh);
  assert.equal(stats.watertight, true);
});

test('a GLB with the wrong magic is refused', () => {
  assert.throws(() => parseGLB(new ArrayBuffer(20)), /Not a GLB file/);
});

test('an OBJ exported by this project can be read back', () => {
  const result = reconstruct(makeCircleImage(40, 12), { maxSize: 40 });
  const text = toOBJ(result.mesh, { name: 'circle' });
  const raw = parseOBJ(text);
  assert.equal(raw.positions.length, result.mesh.positions.length);
  assert.equal(raw.indices.length, result.mesh.indices.length);
  assert.equal(raw.hasColour, true);
  const stats = meshStats(meshFromRaw(raw));
  assert.equal(stats.watertight, true);
});

test('an OBJ without colours still loads', () => {
  const raw = parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  assert.equal(raw.positions.length, 9);
  assert.equal(raw.indices.length, 3);
  assert.equal(raw.hasColour, false);
});

test('a rotated and scaled import keeps its shape', () => {
  const result = reconstruct(makeToyImage(120), { maxSize: 120 });
  const raw = parseGLB(toGLB(result.mesh));
  const mesh = meshFromRaw(raw);
  const before = meshStats(mesh).size;
  const moved = transformMesh(mesh, { scale: 2 });
  const after = meshStats(moved).size;
  assert.ok(Math.abs(after.x - before.x * 2) < 1e-4);
  assert.ok(Math.abs(after.z - before.z * 2) < 1e-4);
});
