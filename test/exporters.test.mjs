import test from 'node:test';
import assert from 'node:assert/strict';

import { toOBJ, toSTL, toGLB, exportMesh } from '../assets/exporters.js';
import { reconstruct, meshStats, transformMesh } from '../assets/reconstruct.js';
import { makeCircleImage } from './fixtures.mjs';

const result = reconstruct(makeCircleImage(40, 12), { maxSize: 40, detail: 0 });
const mesh = result.mesh;

test('OBJ has a vertex line per vertex and a face line per triangle', () => {
  const text = toOBJ(mesh, { name: 'circle' });
  const lines = text.trim().split('\n');
  const vertices = lines.filter((line) => line.startsWith('v '));
  const faces = lines.filter((line) => line.startsWith('f '));
  assert.equal(vertices.length, mesh.positions.length / 3);
  assert.equal(faces.length, mesh.indices.length / 3);
  assert.match(lines[0], /^# circle/);
  assert.match(text, /units: millimetres/);
});

test('OBJ vertices carry colour and faces are one based', () => {
  const lines = toOBJ(mesh).trim().split('\n');
  const vertex = lines.find((line) => line.startsWith('v ')).split(' ');
  assert.equal(vertex.length, 7);
  const colour = vertex.slice(4).map(Number);
  assert.ok(colour.every((value) => value >= 0 && value <= 1));
  const face = lines.find((line) => line.startsWith('f ')).split(' ').slice(1).map((token) => Number(token.split('/')[0]));
  assert.equal(face.length, 3);
  assert.ok(face.every((index) => index >= 1 && index <= mesh.positions.length / 3));
});

test('OBJ writes one texture coordinate per vertex, inside the picture', () => {
  const lines = toOBJ(mesh).trim().split('\n');
  const uvs = lines.filter((line) => line.startsWith('vt '));
  assert.equal(uvs.length, mesh.positions.length / 3);
  const face = lines.find((line) => line.startsWith('f ')).split(' ').slice(1);
  assert.ok(face.every((token) => /^\d+\/\d+$/.test(token)), 'faces reference v and vt: ' + face.join(' '));
  for (const line of uvs) {
    const [, u, v] = line.split(' ').map(Number);
    assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, 'uv outside the picture: ' + line);
  }
});

test('STL is binary with the right byte count', () => {
  const buffer = toSTL(mesh, { name: 'circle' });
  const triangles = mesh.indices.length / 3;
  assert.equal(buffer.byteLength, 84 + triangles * 50);
  const view = new DataView(buffer);
  assert.equal(view.getUint32(80, true), triangles);
});

test('STL normals are unit length', () => {
  const buffer = toSTL(mesh);
  const view = new DataView(buffer);
  for (let t = 0; t < Math.min(20, mesh.indices.length / 3); t += 1) {
    const offset = 84 + t * 50;
    const length = Math.hypot(view.getFloat32(offset, true), view.getFloat32(offset + 4, true), view.getFloat32(offset + 8, true));
    assert.ok(Math.abs(length - 1) < 1e-4, 'normal length ' + length);
  }
});

function readGlb(buffer) {
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const total = view.getUint32(8, true);
  const jsonLength = view.getUint32(12, true);
  const jsonType = view.getUint32(16, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
  const binStart = 20 + jsonLength;
  const binLength = view.getUint32(binStart, true);
  const binType = view.getUint32(binStart + 4, true);
  const bin = new Uint8Array(buffer, binStart + 8, binLength);
  return { magic, version, total, jsonLength, jsonType, json, bin, binType, binLength };
}

test('GLB has a valid header and two chunks', () => {
  const buffer = toGLB(mesh, { name: 'circle' });
  const glb = readGlb(buffer);
  assert.equal(glb.magic, 0x46546c67);
  assert.equal(glb.version, 2);
  assert.equal(glb.total, buffer.byteLength);
  assert.equal(glb.jsonType, 0x4e4f534a);
  assert.equal(glb.binType, 0x004e4942);
  assert.equal(glb.jsonLength % 4, 0);
  assert.equal(glb.binLength % 4, 0);
  assert.equal(glb.json.asset.version, '2.0');
});

test('GLB accessors describe the mesh', () => {
  const buffer = toGLB(mesh);
  const { json } = readGlb(buffer);
  const primitive = json.meshes[0].primitives[0];
  const vertices = mesh.positions.length / 3;
  assert.equal(json.accessors[primitive.attributes.POSITION].count, vertices);
  assert.equal(json.accessors[primitive.attributes.NORMAL].count, vertices);
  assert.equal(json.accessors[primitive.attributes.COLOR_0].count, vertices);
  assert.equal(json.accessors[primitive.indices].count, mesh.indices.length);
  assert.equal(json.accessors[primitive.indices].componentType, 5125);

  const stats = meshStats(mesh);
  const positionAccessor = json.accessors[primitive.attributes.POSITION];
  assert.ok(Math.abs(positionAccessor.min[0] - stats.min.x) < 0.001);
  assert.ok(Math.abs(positionAccessor.max[2] - stats.max.z) < 0.001);
});

test('GLB binary chunk holds the positions', () => {
  const buffer = toGLB(mesh);
  const { json, bin } = readGlb(buffer);
  const accessor = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
  const view = json.bufferViews[accessor.bufferView];
  const floats = new Float32Array(bin.buffer, bin.byteOffset + view.byteOffset, 9);
  assert.ok(Math.abs(floats[0] - mesh.positions[0]) < 1e-6);
  assert.ok(Math.abs(floats[1] - mesh.positions[1]) < 1e-6);
  assert.ok(Math.abs(floats[2] - mesh.positions[2]) < 1e-6);
});

test('every buffer view is four byte aligned', () => {
  const { json } = readGlb(toGLB(mesh));
  for (const view of json.bufferViews) {
    assert.equal(view.byteOffset % 4, 0);
  }
});

test('exportMesh picks the format', () => {
  assert.equal(exportMesh(mesh, 'obj').extension, 'obj');
  assert.equal(exportMesh(mesh, 'stl').mime, 'model/stl');
  assert.equal(exportMesh(mesh, 'glb').mime, 'model/gltf-binary');
  assert.throws(() => exportMesh(mesh, 'step'), /Unknown export format/);
});

test('a scaled mesh exports in millimetres', () => {
  const scaled = reconstruct(makeCircleImage(40, 12), { maxSize: 40, detail: 0, unit: 0.5 });
  const obj = toOBJ(scaled.mesh);
  const firstVertex = obj.split('\n').find((line) => line.startsWith('v ')).split(' ').map(Number);
  assert.ok(Math.abs(firstVertex[1]) <= 25);
});

// A real one pixel PNG, so the test exercises the same bytes a browser makes.
const ONE_PIXEL_PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
));

test('a textured GLB embeds the PNG and the texture coordinates', () => {
  const buffer = toGLB(mesh, { name: 'circle', texturePng: ONE_PIXEL_PNG });
  const { json, bin, binLength } = readGlb(buffer);
  const primitive = json.meshes[0].primitives[0];
  assert.ok(primitive.attributes.TEXCOORD_0 !== undefined, 'TEXCOORD_0 is written');
  assert.equal(json.accessors[primitive.attributes.TEXCOORD_0].type, 'VEC2');
  assert.equal(json.accessors[primitive.attributes.TEXCOORD_0].count, mesh.positions.length / 3);
  // With a texture the colour comes from the image, so vertex colours stay out.
  assert.equal(primitive.attributes.COLOR_0, undefined);
  assert.equal(json.images.length, 1);
  assert.equal(json.images[0].mimeType, 'image/png');
  assert.ok(json.materials[0].pbrMetallicRoughness.baseColorTexture, 'the material points at the texture');
  assert.equal(json.textures[0].source, 0);
  // The PNG bytes are really in the binary chunk.
  const imageView = json.bufferViews[json.images[0].bufferView];
  const embedded = bin.slice(imageView.byteOffset, imageView.byteOffset + imageView.byteLength);
  assert.equal(embedded.length, ONE_PIXEL_PNG.length);
  assert.deepEqual(Array.from(embedded.slice(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(binLength >= imageView.byteOffset + imageView.byteLength);
  assert.equal(binLength % 4, 0);
});

test('a GLB without a texture keeps vertex colours', () => {
  const { json } = readGlb(toGLB(mesh));
  const primitive = json.meshes[0].primitives[0];
  assert.equal(primitive.attributes.COLOR_0, 0 + 2);
  assert.equal(json.images, undefined);
  assert.equal(primitive.material, undefined);
});

test('the texture coordinates survive a scale and rotate for export', () => {
  const moved = transformMesh(mesh, { rotate: [0.3, 0.6, 0.1], scale: 2 });
  assert.ok(moved.uvs && moved.uvs.length === mesh.uvs.length);
  assert.deepEqual(Array.from(moved.uvs.slice(0, 4)), Array.from(mesh.uvs.slice(0, 4)));
  assert.ok(moved.texture, 'the texture travels with the mesh');
});
