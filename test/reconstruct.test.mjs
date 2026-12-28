import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resizeImage,
  segment,
  distanceTransform,
  buildHeightField,
  buildMesh,
  meshStats,
  transformMesh,
  scaleToSize,
  reconstruct,
  luminance
} from '../assets/reconstruct.js';

import {
  makeCircleImage,
  makeSquareImage,
  makeRingImage,
  makeTwoBlobs,
  makeToyImage,
  makeImage,
  fillCircle
} from './fixtures.mjs';

const countMask = (mask) => mask.reduce((sum, value) => sum + (value ? 1 : 0), 0);

test('resize keeps the aspect ratio', () => {
  const image = makeImage(400, 200);
  const resized = resizeImage(image, 100);
  assert.equal(resized.width, 100);
  assert.equal(resized.height, 50);
});

test('resize leaves small images alone', () => {
  const image = makeImage(80, 60);
  const resized = resizeImage(image, 220);
  assert.equal(resized.width, 80);
  assert.equal(resized.height, 60);
});

test('segment finds a circle on a plain background', () => {
  const image = makeCircleImage(64, 20);
  const result = segment(image);
  const area = Math.PI * 20 * 20;
  const coverage = countMask(result.mask);
  assert.ok(Math.abs(coverage - area) / area < 0.12, 'mask area ' + coverage + ' should be near ' + Math.round(area));
  assert.deepEqual(result.background, [250, 250, 250]);
  assert.ok(result.bbox.width >= 39 && result.bbox.width <= 41, 'bbox width ' + result.bbox.width);
  assert.ok(result.bbox.height >= 39 && result.bbox.height <= 41, 'bbox height ' + result.bbox.height);
});

test('segment keeps the largest blob only', () => {
  const image = makeTwoBlobs(80);
  const result = segment(image);
  const bbox = result.bbox;
  assert.ok(bbox.x1 < 50, 'the small blob at x=66 should be dropped, bbox ends at ' + bbox.x1);
});

test('segment fills a hole inside the subject', () => {
  const image = makeRingImage(72, 26, 12);
  const result = segment(image);
  const area = Math.PI * 26 * 26;
  const coverage = countMask(result.mask);
  assert.ok(coverage > area * 0.9, 'the hole should be filled, coverage ' + coverage + ' vs disc ' + Math.round(area));
});

test('segment handles a subject that touches no border', () => {
  const image = makeSquareImage(64, 10);
  const result = segment(image);
  assert.ok(result.coverage > 0.4 && result.coverage < 0.6, 'coverage ' + result.coverage);
});

test('a tolerance of zero leaves only the exact background out', () => {
  const image = makeCircleImage(48, 14);
  const result = segment(image, { tolerance: 0 });
  assert.ok(result.coverage > 0.2);
});

test('distance transform peaks in the middle and is zero outside', () => {
  const image = makeSquareImage(40, 5);
  const { mask, width, height } = segment(image);
  const distance = distanceTransform(mask, width, height);
  const centre = distance[(height >> 1) * width + (width >> 1)];
  const corner = distance[2 * width + 2];
  assert.equal(corner, 0);
  assert.ok(centre > 10, 'centre distance ' + centre);
});

test('height field is zero at the edge and tallest in the middle', () => {
  const image = makeCircleImage(64, 20);
  const info = segment(image);
  const lum = luminance(image);
  const heights = buildHeightField({ mask: info.mask, lum, width: info.width, height: info.height, bbox: info.bbox, options: { depth: 0.5, detail: 0 } });
  let max = 0;
  let maxIndex = 0;
  for (let i = 0; i < heights.length; i += 1) {
    if (heights[i] > max) {
      max = heights[i];
      maxIndex = i;
    }
  }
  const centre = (info.height >> 1) * info.width + (info.width >> 1);
  assert.ok(max > 5, 'peak height ' + max);
  assert.ok(heights[centre] > max * 0.95, 'the centre should sit on the plateau, centre ' + heights[centre] + ' peak ' + max);
  assert.ok(maxIndex > 0);
  assert.equal(heights[info.bbox.y0 * info.width + info.bbox.x0], 0);
});

test('the mesh is a closed shell', () => {
  const image = makeCircleImage(64, 20);
  const result = reconstruct(image, { maxSize: 64 });
  const stats = result.stats;
  assert.ok(stats.triangles > 1000, 'triangles ' + stats.triangles);
  assert.equal(stats.watertight, true, 'open edges: ' + stats.openEdges + ', non manifold: ' + stats.nonManifoldEdges);
  assert.equal(stats.openEdges, 0);
  assert.equal(stats.nonManifoldEdges, 0);
});

test('every vertex has a usable normal', () => {
  const image = makeToyImage(180);
  const result = reconstruct(image, { maxSize: 120 });
  const normals = result.mesh.normals;
  let weak = 0;
  let broken = 0;
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (Number.isNaN(length)) broken += 1;
    else if (length < 0.9) weak += 1;
  }
  assert.equal(broken, 0, 'no normal may be NaN');
  assert.equal(weak, 0, weak + ' vertices have a normal that is not unit length');
});

test('the mesh has a front, a back and a rim', () => {
  const image = makeSquareImage(40, 8);
  const result = reconstruct(image, { maxSize: 40, detail: 0 });
  const stats = result.stats;
  assert.ok(stats.size.z > 0.5, 'thickness ' + stats.size.z);
  assert.ok(stats.size.x > 20 && stats.size.x < 30, 'width ' + stats.size.x);
});

test('triangle count follows cells and boundary edges', () => {
  const image = makeSquareImage(24, 4);
  const info = segment(image);
  const lum = luminance(image);
  const heights = buildHeightField({ mask: info.mask, lum, width: info.width, height: info.height, bbox: info.bbox });
  const mesh = buildMesh({ mask: info.mask, heights, image, width: info.width, height: info.height, bbox: info.bbox });
  const cells = countMask(info.mask);
  const expected = cells * 4 + mesh.stats.boundaryEdges * 2;
  assert.equal(mesh.indices.length / 3, expected);
});

test('a crop keeps the mesh closed and smaller', () => {
  const image = makeSquareImage(60, 6);
  const full = reconstruct(image, { maxSize: 60, detail: 0 });
  const cropped = reconstruct(image, { maxSize: 60, detail: 0, crop: { x0: 10, y0: 6, x1: 40, y1: 53 } });
  assert.equal(cropped.stats.watertight, true);
  assert.ok(cropped.stats.size.x < full.stats.size.x, 'cropped width ' + cropped.stats.size.x + ' vs ' + full.stats.size.x);
});

test('a solid colour overrides the photo colours', () => {
  const image = makeCircleImage(32, 10, [200, 20, 20]);
  const result = reconstruct(image, { maxSize: 32, solidColour: [0, 0, 255] });
  const colours = result.mesh.colors;
  assert.equal(colours[0], 0);
  assert.equal(colours[1], 0);
  assert.equal(colours[2], 1);
});

test('scale and rotate transform the mesh', () => {
  const image = makeSquareImage(40, 8);
  const result = reconstruct(image, { maxSize: 40, detail: 0 });
  const doubled = transformMesh(result.mesh, { scale: 2 });
  const before = meshStats(result.mesh).size;
  const after = meshStats(doubled).size;
  assert.ok(Math.abs(after.x - before.x * 2) < 0.001);
  assert.ok(Math.abs(after.z - before.z * 2) < 0.001);

  const turned = transformMesh(result.mesh, { rotate: [0, 0, Math.PI / 2] });
  const turnedSize = meshStats(turned).size;
  assert.ok(Math.abs(turnedSize.x - before.y) < 0.001, 'x ' + turnedSize.x + ' should match the old y ' + before.y);
});

test('scaleToSize makes the longest side the requested size', () => {
  const image = makeSquareImage(40, 8);
  const result = reconstruct(image, { maxSize: 40, detail: 0 });
  const scaled = scaleToSize(result.mesh, 100);
  const stats = meshStats(scaled.mesh);
  const longest = Math.max(stats.size.x, stats.size.y, stats.size.z);
  assert.ok(Math.abs(longest - 100) < 0.01, 'longest side ' + longest);
});

test('the full pipeline returns image, mask, heights and mesh', () => {
  const image = makeToyImage(180);
  const result = reconstruct(image, { maxSize: 120 });
  assert.ok(result.image.width <= 120);
  assert.ok(result.maskInfo.coverage > 0.05);
  assert.equal(result.heights.length, result.image.width * result.image.height);
  assert.ok(result.mesh.positions.length > 0);
  assert.equal(result.stats.watertight, true);
});

test('a blank photo produces no mesh instead of crashing', () => {
  const blank = makeImage(40, 40, [255, 255, 255]);
  const result = reconstruct(blank, { maxSize: 40 });
  assert.equal(result.mesh, null);
  assert.equal(result.maskInfo.bbox, null);
});
