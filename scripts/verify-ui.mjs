#!/usr/bin/env node
/**
 * Browser smoke test. Serves the project, opens it in headless Chrome over the
 * DevTools protocol, loads the samples, orbits and zooms with real input
 * events, cuts the mesh, switches to a solid colour and builds all three export
 * files.
 *
 *   node scripts/verify-ui.mjs
 *   node scripts/verify-ui.mjs --screenshot /downloads/meshify.png --sample apple
 *
 * Needs google-chrome (or chromium) on PATH. No npm packages.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { open, shutdown, sleep } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1];
};

const screenshotPath = option('--screenshot');
const screenshotSample = option('--sample') || 'apple';
const port = Number(option('--port') || 8792);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  let filePath = path.join(root, decodeURIComponent(url.pathname));
  if (url.pathname === '/') filePath = path.join(root, 'index.html');
  if (!filePath.startsWith(root)) {
    response.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404).end('not found');
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[path.extname(filePath)] || 'application/octet-stream' });
    response.end(data);
  });
});

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  process.stdout.write((ok ? 'ok   ' : 'FAIL ') + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail)) + '\n');
}

async function waitForMesh(session) {
  for (let i = 0; i < 150; i += 1) {
    const ready = await session.evaluate('Boolean(window.meshify && window.meshify.summary())');
    if (ready) return true;
    await sleep(100);
  }
  return false;
}

async function loadSample(session, name) {
  await session.evaluate(`window.meshify.loadSample(${JSON.stringify(name)})`);
  await waitForMesh(session);
  await sleep(150);
  return session.evaluate('window.meshify.summary()');
}

async function main() {
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const session = await open('http://127.0.0.1:' + port + '/');
  for (let i = 0; i < 150; i += 1) {
    if (await session.evaluate('Boolean(window.meshify)')) break;
    await sleep(100);
  }
  check('the page module starts', await session.evaluate('Boolean(window.meshify)'));
  await session.evaluate(`document.querySelector('#pipeline-mode button[data-pipeline="builtin"]').click()`);
  await sleep(150);

  const toy = await loadSample(session, 'toy');
  check('the toy sample becomes a mesh', Boolean(toy) && toy.triangles > 1000, toy && { triangles: toy.triangles, vertices: toy.vertices });
  check('the mesh is closed', Boolean(toy) && toy.watertight === true && toy.openEdges === 0, toy && { watertight: toy.watertight, open: toy.openEdges });
  check('the subject is separated from the background', Boolean(toy) && toy.coverage > 0.05 && toy.coverage < 0.9, toy && toy.coverage);
  check('the mesh has real thickness', Boolean(toy) && toy.size.z > 2, toy && toy.size);
  check('the mesh is painted with a texture from the photo', Boolean(toy) && toy.textured === true && /x/.test(String(toy.textureSize)), toy && { textured: toy.textured, textureSize: toy.textureSize });

  const hud = await session.evaluate('document.getElementById("hud-stats").textContent');
  check('the heads up display reports the mesh', /triangles/.test(hud) && /closed mesh/.test(hud), hud);

  const box = await session.evaluate('(() => { const r = document.getElementById("view").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()');
  const startX = Math.round(box.x + box.w * 0.5);
  const startY = Math.round(box.y + box.h * 0.5);
  const before = await session.evaluate('window.meshify.summary()');
  await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y: startY, button: 'left', clickCount: 1 });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX + 140, y: startY + 30, button: 'left', buttons: 1 });
  await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: startX + 140, y: startY + 30, button: 'left', clickCount: 1 });
  await sleep(200);
  const orbited = await session.evaluate('window.meshify.summary()');
  check('dragging orbits the camera', Math.abs(orbited.theta - before.theta) > 0.2, { before: before.theta, after: orbited.theta });

  await session.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: startX, y: startY, deltaX: 0, deltaY: -420 });
  await sleep(200);
  const zoomed = await session.evaluate('window.meshify.summary()');
  check('the wheel zooms', zoomed.radius < orbited.radius, { before: orbited.radius, after: zoomed.radius });

  const full = await session.evaluate('window.meshify.summary()');
  await session.evaluate(`(() => {
    const slider = document.getElementById('cut-front');
    slider.value = 45;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(600);
  const cut = await session.evaluate('window.meshify.summary()');
  check('cutting the front flattens the model', cut.size.z < full.size.z * 0.95, { before: full.size.z, after: cut.size.z });
  check('the cut mesh is still closed', cut.watertight === true, { watertight: cut.watertight, open: cut.openEdges });
  await session.evaluate(`(() => {
    const slider = document.getElementById('cut-front');
    slider.value = 100;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(500);

  await session.evaluate(`(() => {
    const slider = document.getElementById('trim-left');
    slider.value = 20;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(600);
  const trimmed = await session.evaluate('window.meshify.summary()');
  check('trimming crops the mesh and keeps it closed', trimmed.size.x < full.size.x && trimmed.watertight === true, { before: full.size.x, after: trimmed.size.x, watertight: trimmed.watertight });
  await session.evaluate(`(() => {
    const slider = document.getElementById('trim-left');
    slider.value = 0;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(500);

  await session.evaluate('document.querySelector(\'#colour-mode button[data-mode="solid"]\').click()');
  await sleep(150);
  const solid = await session.evaluate('window.meshify.summary()');
  check('the colour mode switches to solid', solid.colourMode === 'solid', solid.colourMode);
  await session.evaluate('document.querySelector(\'#colour-mode button[data-mode="photo"]\').click()');

  const obj = await session.evaluate('window.meshify.exportBytes("obj")');
  check('OBJ export has vertices and faces', Boolean(obj) && obj.length > 1000 && /^#/.test(obj.head), obj && { length: obj.length });
  const stl = await session.evaluate('window.meshify.exportBytes("stl")');
  const expectedStl = 84 + 50 * toy.triangles;
  check('STL export is binary with the right size', Boolean(stl) && stl.length === expectedStl, { length: stl && stl.length, expected: expectedStl });
  const glb = await session.evaluate('window.meshify.exportBytes("glb")');
  check('GLB export starts with the glTF magic', Boolean(glb) && glb.magic === '67 6c 54 46', glb && { length: glb.length, magic: glb.magic });

  const textured = await session.evaluate(`(() => {
    const out = window.meshify.exportBytes('glb');
    const bytes = new Uint8Array(out.data);
    const view = new DataView(bytes.buffer);
    const jsonLength = view.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + jsonLength)));
    const primitive = json.meshes[0].primitives[0];
    return {
      images: (json.images || []).length,
      mime: json.images && json.images[0] ? json.images[0].mimeType : null,
      material: Boolean(json.materials && json.materials[0] && json.materials[0].pbrMetallicRoughness.baseColorTexture),
      texcoord: primitive.attributes.TEXCOORD_0 !== undefined,
      vertexColour: primitive.attributes.COLOR_0 !== undefined
    };
  })()`);
  check('the GLB carries the photo as an embedded PNG', Boolean(textured) && textured.images === 1 && textured.mime === 'image/png' && textured.material, textured);
  check('the GLB has texture coordinates and no doubled colour', Boolean(textured) && textured.texcoord === true && textured.vertexColour === false, textured);

  const surface = await session.evaluate(`(() => {
    const out = window.meshify.exportBytes('obj');
    const lines = out.data.split(String.fromCharCode(10));
    return {
      vt: lines.filter((line) => line.startsWith('vt ')).length,
      face: (lines.find((line) => line.startsWith('f ')) || '')
    };
  })()`);
  check('the OBJ writes texture coordinates and faces that use them', Boolean(surface) && surface.vt > 100 && /^f \d+\/\d+/.test(surface.face), surface);

  const roundTrip = await session.evaluate(`(async () => {
    const out = window.meshify.exportBytes('glb');
    window.meshify.loadMeshBytes(new Uint8Array(out.data), 'roundtrip.glb');
    await new Promise((resolve) => setTimeout(resolve, 400));
    return window.meshify.summary();
  })()`);
  check('an exported GLB opens again as a mesh', Boolean(roundTrip) && roundTrip.mode === 'mesh' && roundTrip.watertight === true, roundTrip && { mode: roundTrip.mode, triangles: roundTrip.triangles, watertight: roundTrip.watertight });
  check('the imported mesh keeps its triangle count', Boolean(roundTrip) && Math.abs(roundTrip.triangles - toy.triangles) < 10, { before: toy.triangles, after: roundTrip && roundTrip.triangles });

  await session.evaluate(`(() => {
    const slider = document.getElementById('mesh-cut-plane');
    slider.value = 55;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(700);
  const cutImport = await session.evaluate('window.meshify.summary()');
  check('cutting an imported mesh keeps it closed', Boolean(cutImport) && cutImport.watertight === true && cutImport.size.z < roundTrip.size.z * 0.9, cutImport && { before: roundTrip.size.z, after: cutImport.size.z, watertight: cutImport.watertight });
  await session.evaluate(`(() => {
    const slider = document.getElementById('mesh-cut-plane');
    slider.value = 100;
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(400);

  const apple = await loadSample(session, 'apple');
  check('the apple sample becomes a closed mesh', Boolean(apple) && apple.watertight === true && apple.triangles > 500, apple && { triangles: apple.triangles, watertight: apple.watertight });
  const mug = await loadSample(session, 'mug');
  check('the mug sample becomes a closed mesh', Boolean(mug) && mug.watertight === true, mug && { triangles: mug.triangles, watertight: mug.watertight });
  check('the matte cleanup reports what it dropped', Boolean(apple) && Boolean(apple.cleanup), apple && apple.cleanup);

  if (screenshotPath) {
    await session.evaluate(`window.meshify.loadSample(${JSON.stringify(screenshotSample)})`);
    await waitForMesh(session);
    await sleep(400);
    const width = Number(option('--width') || 1440);
    const height = Number(option('--height') || 900);
    await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(500);
    const shot = await session.screenshot(screenshotPath, { width, height });
    check('screenshot written', fs.existsSync(screenshotPath), shot);
  }

  const modelRun = await session.evaluate(`(async () => {
    const models = await import('./assets/models.js');
    const started = performance.now();
    await models.loadModel('rmbg');
    await models.loadModel('depth');
    const loadMs = performance.now() - started;
    const bitmap = await createImageBitmap(await (await fetch('samples/apple.png')).blob());
    const canvas = document.createElement('canvas');
    canvas.width = 200; canvas.height = 200;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0, 200, 200);
    const pixels = context.getImageData(0, 0, 200, 200);
    const image = { width: 200, height: 200, data: pixels.data };
    const t1 = performance.now();
    const alpha = await models.segmentAlpha(await models.loadModel('rmbg'), image, 'rmbg');
    const t2 = performance.now();
    const depth = await models.estimateDepth(await models.loadModel('depth'), image);
    const t3 = performance.now();
    let covered = 0;
    for (const value of alpha) if (value > 0.5) covered += 1;
    return { loadMs: Math.round(loadMs), segMs: Math.round(t2 - t1), depthMs: Math.round(t3 - t2), coverage: covered / alpha.length, depthMean: depth.reduce((a, b) => a + b, 0) / depth.length };
  })()`);
  check('both models load and run in the browser', Boolean(modelRun) && modelRun.coverage > 0.15 && modelRun.coverage < 0.6 && modelRun.depthMean > 0, modelRun);

  check('no console errors', session.errors.length === 0, session.errors.slice(0, 3));

  session.close();
  server.close();
  await shutdown();

  const failed = results.filter((result) => !result.ok);
  process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed\n');
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(async (error) => {
  process.stderr.write((error && error.stack) || String(error));
  process.stderr.write('\n');
  try { server.close(); } catch (e) { /* ignore */ }
  await shutdown();
  process.exit(1);
});
