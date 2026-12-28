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
  reconstructFromMaps,
  cleanMatte,
  decontaminate,
  buildTexture,
  maskFromAlpha,
  luminance
} from '../assets/reconstruct.js';

import {
  makeCircleImage,
  makeSquareImage,
  makeRingImage,
  makeTwoBlobs,
  makeToyImage,
  makeImage,
  makeMixedRimImage,
  makeSpeckledMatte,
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

/* ------------------------------------------------------------ matte work */

test('the matte cleanup drops speckle and stray islands', () => {
  const size = 64;
  const alpha = makeSpeckledMatte(size, 18);
  const before = alpha.reduce((sum, value) => sum + (value >= 0.5 ? 1 : 0), 0);
  const cleaned = cleanMatte(alpha, size, size);
  const after = countMask(cleaned.mask);
  assert.ok(cleaned.stats.speckle > 0, 'speckle pixels were found: ' + cleaned.stats.speckle);
  assert.ok(cleaned.stats.islands >= 1, 'the island was counted: ' + cleaned.stats.islands);
  assert.ok(after < before, 'the mask lost the debris: ' + before + ' -> ' + after);
  // Nothing outside the disc survives.
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  let outside = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (cleaned.mask[y * size + x] && Math.hypot(x - cx, y - cy) > 19.5) outside += 1;
    }
  }
  assert.equal(outside, 0, outside + ' pixels outside the disc survived');
});

test('the matte cleanup feathers the rim and keeps the body solid', () => {
  const size = 64;
  const { alpha } = makeMixedRimImage(size, 20);
  const cleaned = cleanMatte(alpha, size, size);
  let soft = 0;
  let body = 0;
  for (let i = 0; i < cleaned.alpha.length; i += 1) {
    if (cleaned.alpha[i] > 0.02 && cleaned.alpha[i] < 0.98) soft += 1;
    if (cleaned.alpha[i] === 1) body += 1;
  }
  assert.ok(soft >= 40, 'the rim has a ramp of soft values: ' + soft);
  assert.ok(body > 200, 'the body is fully opaque: ' + body);
});

test('decontamination takes the background back out of the rim', () => {
  const size = 64;
  const { image, alpha, radius } = makeMixedRimImage(size, 20);
  const clean = decontaminate(image, alpha, size, size);
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  let checked = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= radius - 1 || d > radius) continue;
      const i = (y * size + x) * 3;
      const red = clean[i];
      const green = clean[i + 1];
      const blue = clean[i + 2];
      // The photo says (232, 162, 156) there; the subject is (214, 74, 58).
      assert.ok(Math.abs(red - 214) < 26, 'rim red ' + red.toFixed(0));
      assert.ok(Math.abs(green - 74) < 26, 'rim green ' + green.toFixed(0));
      assert.ok(Math.abs(blue - 58) < 26, 'rim blue ' + blue.toFixed(0));
      checked += 1;
    }
  }
  assert.ok(checked > 80, 'checked ' + checked + ' rim pixels');
});

test('the texture carries the subject past the silhouette, not the background', () => {
  const size = 64;
  const { image, alpha, radius } = makeMixedRimImage(size, 20);
  const texture = buildTexture(image, alpha, size, size);
  assert.equal(texture.width, size);
  assert.equal(texture.data.length, size * size * 4);
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  // Just outside the silhouette the texture has to be subject colour, because a
  // sample at the edge lands there and a white value would show as a halo.
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      if (d < radius + 1 || d > radius + 3) continue;
      const p = (y * size + x) * 4;
      assert.ok(texture.data[p] > 150 && texture.data[p + 1] < 140, 'outside pixel is still background: ' + [texture.data[p], texture.data[p + 1], texture.data[p + 2]]);
      assert.equal(texture.data[p + 3], 0, 'outside alpha should be clear');
    }
  }
});

test('the mask from a matte is the cleaned one', () => {
  const size = 64;
  const alpha = makeSpeckledMatte(size, 18);
  const mask = maskFromAlpha(alpha, size, size);
  assert.equal(countMask(mask), countMask(cleanMatte(alpha, size, size).mask));
});

test('the mesh carries texture coordinates that point into the photo', () => {
  const image = makeCircleImage(40, 12);
  const result = reconstruct(image, { maxSize: 40, detail: 0 });
  const mesh = result.mesh;
  assert.ok(mesh.uvs, 'the mesh has uvs');
  assert.equal(mesh.uvs.length, (mesh.positions.length / 3) * 2);
  assert.ok(mesh.texture, 'the mesh carries a texture');
  assert.equal(mesh.texture.width, result.image.width);
  for (let i = 0; i < mesh.uvs.length; i += 2) {
    assert.ok(mesh.uvs[i] >= 0 && mesh.uvs[i] <= 1, 'u ' + mesh.uvs[i]);
    assert.ok(mesh.uvs[i + 1] >= 0 && mesh.uvs[i + 1] <= 1, 'v ' + mesh.uvs[i + 1]);
  }
  // The left edge of the silhouette maps to the left of the picture.
  let leftmost = Infinity;
  let uAtLeft = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (mesh.positions[i] < leftmost) {
      leftmost = mesh.positions[i];
      uAtLeft = mesh.uvs[(i / 3) * 2];
    }
  }
  const bbox = result.maskInfo.bbox;
  const expected = bbox.x0 / result.image.width;
  assert.ok(Math.abs(uAtLeft - expected) < 0.08, 'left rim u ' + uAtLeft.toFixed(3) + ' should be near ' + expected.toFixed(3));
});

test('a model matte and depth make a textured closed mesh', () => {
  const size = 64;
  const { image, alpha } = makeMixedRimImage(size, 20);
  const depth = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      depth[y * size + x] = 1 - Math.hypot(x - size / 2, y - size / 2) / size;
    }
  }
  const result = reconstructFromMaps({ image, alpha, depth, options: {} });
  assert.ok(result.mesh, 'a mesh came out');
  assert.equal(result.stats.watertight, true, 'open edges: ' + result.stats.openEdges);
  assert.ok(result.mesh.uvs && result.mesh.texture);
  assert.ok(result.maskInfo.cleanup, 'the cleanup numbers are reported');
  // The rim of the shell is thinner than the body: the height field follows the
  // soft matte down to zero at the silhouette.
  let rimMax = 0;
  let bodyMax = 0;
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const h = result.heights[y * size + x];
      const d = Math.hypot(x - cx, y - cy);
      if (d > 18) rimMax = Math.max(rimMax, h);
      if (d < 8) bodyMax = Math.max(bodyMax, h);
    }
  }
  assert.ok(rimMax < bodyMax * 0.6, 'rim ' + rimMax.toFixed(2) + ' vs body ' + bodyMax.toFixed(2));
});

test('the texture keeps the working size while the mesh grid stays capped', () => {
  const size = 500;
  const image = makeCircleImage(size, 200);
  const alpha = new Float32Array(size * size);
  const depth = new Float32Array(size * size);
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      alpha[y * size + x] = d <= 200 ? 1 : 0;
      depth[y * size + x] = Math.max(0, 1 - d / size);
    }
  }
  const result = reconstructFromMaps({ image, alpha, depth, options: { gridSize: 200 } });
  assert.equal(result.texture.width, size, 'the texture is the photo at its working size');
  assert.equal(result.maskInfo.width, 200, 'the mesh grid is the capped one');
  assert.ok(result.mesh.uvs.length === (result.mesh.positions.length / 3) * 2);
  assert.equal(result.stats.watertight, true);
});
