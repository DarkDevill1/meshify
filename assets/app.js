import * as THREE from '../vendor/three.module.min.js?v=1.4.0';
import { VERSION } from './version.js?v=1.4.0';
import { reconstruct, reconstructFromMaps, transformMesh, meshStats } from './reconstruct.js?v=1.4.0';
import { loadModel, segmentAlpha, estimateDepth, MODELS, providerOf, hasWebGPU } from './models.js?v=1.4.0';
import { parseGLB, parseOBJ, meshFromRaw, clipMesh } from './meshtools.js?v=1.4.0';
import { exportMesh } from './exporters.js?v=1.4.0';

const $ = (id) => document.getElementById(id);

function paintVersion() {
  const badge = $('version');
  if (!badge) return;
  const models = state.models;
  let suffix = 'built-in';
  if (models.loading) suffix = 'loading models';
  else if (models.error) suffix = 'built-in';
  else if (models.ready && models.mode === 'models') suffix = 'models';
  badge.textContent = 'v' + VERSION + ' · ' + suffix;
  badge.title = 'meshify ' + VERSION + ': ' + (suffix === 'models'
    ? 'BRIA RMBG-1.4 and Depth Anything V2 Small are loaded and running in this tab'
    : suffix === 'loading models'
      ? 'downloading the ONNX models'
      : 'the built-in method is in use, no models loaded');
  const footer = $('footer-version');
  if (footer) footer.textContent = 'v' + VERSION;
}

const state = {
  bitmap: null,
  image: null,
  mode: 'photo',
  rawMesh: null,
  mesh: null,
  stats: null,
  info: {},
  name: 'photo',
  rebuildMs: 0,
  sizeMM: 100,
  rotation: { x: -10, y: 25, z: 0 },
  colourMode: 'photo',
  solid: '#c9d4da',
  brightness: 1,
  pipeline: 'builtin',
  depthModel: 'depthBase',
  maps: null,
  busy: false,
  models: { mode: 'models', ready: false, loading: false, progress: {}, error: null }
};

/* ------------------------------------------------------------------ scene */

const canvas = $('view');
const stage = $('stage');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1014);

const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 40);
let renderer = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
} catch (error) {
  renderer = null;
  const note = document.createElement('p');
  note.className = 'render-error';
  note.textContent = 'This browser could not start WebGL, so the 3D view is off. Reconstruction and the exports below still work.';
  stage.appendChild(note);
}

const group = new THREE.Group();
scene.add(group);

scene.add(new THREE.HemisphereLight(0xd8e8f0, 0x141a1f, 1.15));
const key = new THREE.DirectionalLight(0xffffff, 2.1);
key.position.set(2.4, 3.6, 3.8);
scene.add(key);
const fill = new THREE.DirectionalLight(0x8fb4d0, 0.75);
fill.position.set(-3.2, 1.4, -2.6);
scene.add(fill);

const grid = new THREE.GridHelper(8, 32, 0x223039, 0x161f26);
grid.position.y = -0.52;
scene.add(grid);

const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.05, side: THREE.FrontSide });
// The photo itself, on the mesh, through texture coordinates taken from the
// picture. Vertex colours stay for imported meshes, which have no photo.
const photoMaterial = new THREE.MeshStandardMaterial({ map: null, roughness: 0.62, metalness: 0.05, side: THREE.FrontSide });
let textureObject = null;
let meshObject = null;

const view = { theta: 0.85, phi: 1.2, radius: 2.7, target: new THREE.Vector3(0, 0, 0) };
let needsRender = true;

function requestRender() { needsRender = true; }

function updateCamera() {
  const sinPhi = Math.sin(view.phi);
  camera.position.set(
    view.target.x + view.radius * sinPhi * Math.sin(view.theta),
    view.target.y + view.radius * Math.cos(view.phi),
    view.target.z + view.radius * sinPhi * Math.cos(view.theta)
  );
  camera.lookAt(view.target);
  requestRender();
}

function resize() {
  if (!renderer) return;
  const rect = stage.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  requestRender();
}

new ResizeObserver(resize).observe(stage);
resize();
updateCamera();

function tick() {
  if (renderer && needsRender) {
    renderer.render(scene, camera);
    needsRender = false;
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

/* --------------------------------------------------------------- controls */

const pointers = new Map();
let dragMode = null;
let last = { x: 0, y: 0 };
let pinchDistance = 0;

canvas.addEventListener('contextmenu', (event) => event.preventDefault());

canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  last = { x: event.clientX, y: event.clientY };
  dragMode = event.button === 2 || event.shiftKey ? 'pan' : 'orbit';
  if (pointers.size === 2) {
    dragMode = 'pinch';
    pinchDistance = pointerDistance();
  }
});

canvas.addEventListener('pointermove', (event) => {
  if (!pointers.has(event.pointerId)) return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const dx = event.clientX - last.x;
  const dy = event.clientY - last.y;
  last = { x: event.clientX, y: event.clientY };

  if (dragMode === 'orbit' && pointers.size === 1) {
    view.theta -= dx * 0.008;
    view.phi = Math.min(3.05, Math.max(0.18, view.phi - dy * 0.008));
    updateCamera();
  } else if (dragMode === 'pan') {
    panBy(dx, dy);
  } else if (dragMode === 'pinch' && pointers.size === 2) {
    const distance = pointerDistance();
    if (pinchDistance > 0) {
      view.radius = Math.min(8, Math.max(0.7, view.radius * (pinchDistance / distance)));
      updateCamera();
    }
    pinchDistance = distance;
  }
});

const release = (event) => {
  pointers.delete(event.pointerId);
  if (pointers.size === 0) dragMode = null;
  if (pointers.size === 1) {
    dragMode = 'orbit';
    const only = pointers.values().next().value;
    last = { x: only.x, y: only.y };
  }
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  view.radius = Math.min(8, Math.max(0.7, view.radius * Math.exp(event.deltaY * 0.0012)));
  updateCamera();
}, { passive: false });

function pointerDistance() {
  const values = Array.from(pointers.values());
  if (values.length < 2) return 0;
  return Math.hypot(values[0].x - values[1].x, values[0].y - values[1].y);
}

function panBy(dx, dy) {
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  camera.getWorldDirection(right);
  right.cross(camera.up).normalize();
  up.copy(camera.up).normalize();
  const scale = view.radius * 0.0016;
  view.target.addScaledVector(right, -dx * scale);
  view.target.addScaledVector(up, dy * scale);
  updateCamera();
}

/* ------------------------------------------------------------------ input */

$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  if (file) loadFile(file);
});

$('pick-mesh').addEventListener('click', () => $('mesh-file').click());
$('mesh-file').addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  if (file) loadMeshFile(file);
});

document.querySelectorAll('[data-sample]').forEach((button) => {
  button.addEventListener('click', () => loadSample(button.dataset.sample));
});

['dragenter', 'dragover'].forEach((type) => {
  window.addEventListener(type, (event) => {
    event.preventDefault();
    $('drop-overlay').hidden = false;
  });
});
['dragleave', 'drop'].forEach((type) => {
  window.addEventListener(type, (event) => {
    event.preventDefault();
    if (type === 'dragleave' && event.relatedTarget) return;
    $('drop-overlay').hidden = true;
  });
});
window.addEventListener('drop', (event) => {
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (!file) return;
  if (/\.(glb|obj)$/i.test(file.name)) loadMeshFile(file);
  else loadFile(file);
});

async function loadFile(file) {
  setProgress('Reading ' + file.name);
  try {
    const bitmap = await createImageBitmap(file);
    state.name = file.name.replace(/\.[^.]+$/, '');
    state.mode = 'photo';
    state.rawMesh = null;
    state.bitmap = bitmap;
    showResult();
    if (state.models.mode === 'models' && !state.models.ready && !state.models.loading) ensureModels();
    rebuild();
  } catch (error) {
    setProgress('Could not read that image: ' + error.message);
    window.setTimeout(() => setProgress(''), 2500);
  }
}

async function loadMeshFile(file) {
  setProgress('Reading ' + file.name);
  try {
    const name = file.name;
    if (/\.glb$/i.test(name)) {
      const buffer = await file.arrayBuffer();
      loadMeshBytes(new Uint8Array(buffer), name);
    } else {
      const text = await file.text();
      loadMeshBytes(text, name);
    }
  } catch (error) {
    setProgress('Could not read that mesh: ' + error.message);
    window.setTimeout(() => setProgress(''), 2500);
  }
}

function loadMeshBytes(data, name) {
  const raw = typeof data === 'string' ? parseOBJ(data) : parseGLB(data.buffer ? data.buffer : data);
  state.mode = 'mesh';
  state.bitmap = null;
  state.name = (name || 'mesh').replace(/\.[^.]+$/, '');
  state.rawMesh = meshFromRaw(raw);
  showResult();
  applyMeshCut();
}

async function loadSample(name) {
  setProgress('Loading the sample');
  try {
    const response = await fetch('samples/' + name + '.png', { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    state.name = name;
    state.mode = 'photo';
    state.rawMesh = null;
    state.bitmap = bitmap;
    showResult();
    if (state.models.mode === 'models' && !state.models.ready && !state.models.loading) ensureModels();
    rebuild();
  } catch (error) {
    setProgress('Could not load the sample: ' + error.message);
    window.setTimeout(() => setProgress(''), 2500);
  }
}

function showResult() {
  $('stage-empty').hidden = true;
  $('hud').hidden = false;
  $('hint').hidden = false;
}

function setProgress(text) {
  const box = $('progress');
  if (!text) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $('progress-text').textContent = text;
}

/* ----------------------------------------------------------- reconstruction */

const MESH_LIMIT = 640;
let rebuildTimer = 0;

function scheduleRebuild() {
  window.clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(rebuild, 40);
}

function readOptions() {
  return {
    // The working photo keeps the resolution asked for; only the mesh grid is
    // capped, so the texture stays sharp while the triangle count stays sane.
    maxSize: Number($('resolution').value),
    gridSize: MESH_LIMIT,
    tolerance: Number($('tolerance').value),
    depth: Number($('depth').value) / 100,
    detail: Number($('detail').value) / 100,
    smooth: true,
    cutFront: Number($('cut-front').value) / 100,
    cutBack: Number($('cut-back').value) / 100,
    trim: {
      left: Number($('trim-left').value) / 100,
      right: Number($('trim-right').value) / 100,
      top: Number($('trim-top').value) / 100,
      bottom: Number($('trim-bottom').value) / 100
    }
  };
}

function sampleBitmap() {
  const options = readOptions();
  const bitmap = state.bitmap;
  const scale = Math.min(1, options.maxSize / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(24, Math.round(bitmap.width * scale));
  const height = Math.max(24, Math.round(bitmap.height * scale));
  const canvas2d = document.createElement('canvas');
  canvas2d.width = width;
  canvas2d.height = height;
  const context = canvas2d.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

async function rebuild() {
  if (state.mode !== 'photo' || !state.bitmap) return;
  if (state.busy) {
    scheduleRebuild();
    return;
  }
  state.busy = true;
  const started = performance.now();
  try {
    const options = readOptions();
    const image = sampleBitmap();
    state.image = image;
    let result;

    if (state.models.mode === 'models' && state.models.ready) {
      const key = image.width + 'x' + image.height + ':' + state.depthModel;
      // The models cache per working size, so a slider move re-runs them.
      if (!state.maps || state.maps.key !== key) {
        setProgress('Running the models on your device');
        const segmentation = await loadModel('rmbg');
        const depthModel = await loadModel(state.depthModel);
        const alpha = await segmentAlpha(segmentation, image, 'rmbg');
        const depth = await estimateDepth(depthModel, image);
        state.maps = { key, alpha, depth };
      }
      result = reconstructFromMaps({ image, alpha: state.maps.alpha, depth: state.maps.depth, options });
      state.pipeline = 'models';
    } else {
      // The built-in method is the fallback for weak devices; it stays on the
      // smaller grid.
      result = reconstruct(image, { ...options, maxSize: Math.min(options.maxSize, MESH_LIMIT) });
      state.pipeline = 'builtin';
    }

    state.result = result;
    if (!result.mesh) {
      state.mesh = null;
      state.stats = null;
      $('hud-kind').textContent = 'No subject';
      $('hud-stats').textContent = 'nothing was left after the mask, lower the alpha threshold or try another photo';
      $('stats').textContent = '';
      return;
    }

    state.info = { coverage: result.maskInfo.coverage };
    setMesh(result.mesh);
    state.rebuildMs = performance.now() - started;
    updateHud();
    updateStats();
  } catch (error) {
    state.models.error = error.message;
    state.models.mode = 'builtin';
    updateModelStatus();
    setProgress('');
    state.busy = false;
    rebuild();
    return;
  } finally {
    state.busy = false;
    setProgress('');
  }
}

function applyMeshCut() {
  if (state.mode !== 'mesh' || !state.rawMesh) return;
  const started = performance.now();
  const raw = state.rawMesh;
  const bounds = meshStats(raw);
  const cut = Number($('mesh-cut-plane').value) / 100;
  const keep = $('mesh-cut-keep').value;
  let mesh = raw;
  if (cut < 1) {
    const position = keep === 'below'
      ? bounds.min.z + (bounds.max.z - bounds.min.z) * cut
      : bounds.max.z - (bounds.max.z - bounds.min.z) * cut;
    mesh = clipMesh(raw, { axis: 2, position, keep });
  }
  state.clipInfo = mesh.clip || null;
  state.info = { coverage: null };
  setMesh(mesh);
  state.rebuildMs = performance.now() - started;
  updateHud();
  updateStats();
  setProgress('');
}

function setMesh(mesh) {
  state.mesh = mesh;
  state.stats = meshStats(mesh);
  updateGeometry(mesh);
}

function updateGeometry(mesh) {
  if (meshObject) {
    group.remove(meshObject);
    meshObject.geometry.dispose();
    meshObject = null;
  }
  // Vertex colours arrive as sRGB from the photo; the renderer wants linear.
  const linear = new Float32Array(mesh.colors.length);
  for (let i = 0; i < mesh.colors.length; i += 1) linear[i] = Math.pow(Math.max(0, mesh.colors[i]), 2.2);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(linear, 3));
  if (mesh.texture && mesh.uvs) {
    if (!textureObject || textureObject.userData.source !== mesh.texture) {
      if (textureObject) textureObject.dispose();
      const data = new Uint8Array(mesh.texture.data.buffer, mesh.texture.data.byteOffset, mesh.texture.data.byteLength);
      textureObject = new THREE.DataTexture(data, mesh.texture.width, mesh.texture.height, THREE.RGBAFormat);
      // The texture's first row is the top of the photo, so v runs down from 0.
      textureObject.flipY = false;
      textureObject.colorSpace = THREE.SRGBColorSpace;
      textureObject.minFilter = THREE.LinearMipmapLinearFilter;
      textureObject.magFilter = THREE.LinearFilter;
      textureObject.generateMipmaps = true;
      textureObject.anisotropy = 4;
      textureObject.userData.source = mesh.texture;
      textureObject.needsUpdate = true;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
    photoMaterial.map = textureObject;
    photoMaterial.needsUpdate = true;
  }
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.center();
  geometry.computeBoundingSphere();

  const radius = geometry.boundingSphere ? geometry.boundingSphere.radius : 1;
  group.scale.setScalar(1 / (radius * 2));
  meshObject = new THREE.Mesh(geometry, materialFor(mesh));
  group.add(meshObject);

  group.rotation.set(deg(state.rotation.x), deg(state.rotation.y), deg(state.rotation.z));
  requestRender();
}

const deg = (value) => (value * Math.PI) / 180;

function updateHud() {
  if (!state.stats) return;
  const stats = state.stats;
  const pipeline = state.pipeline === 'models' ? 'models' : 'built-in';
  const coverage = state.info.coverage || 0;
  if (state.mode === 'photo' && coverage > 0.8) {
    $('hud-stats').textContent = 'the mask kept ' + Math.round(coverage * 100) + '% of the frame, so this photo has no clear subject; try one object on a plainer background';
    $('hud-kind').textContent = 'no clear subject';
    return;
  }
  const kind = state.mode === 'mesh' ? 'imported mesh' : Math.round((state.info.coverage || 0) * 100) + '% subject · ' + pipeline;
  $('hud-kind').textContent = kind;
  const took = state.rebuildMs >= 1000 ? (state.rebuildMs / 1000).toFixed(1) + ' s' : Math.round(state.rebuildMs) + ' ms';
  $('hud-stats').textContent = formatCount(stats.triangles) + ' triangles · ' + formatCount(stats.vertices) + ' vertices · ' +
    (stats.watertight ? 'closed mesh' : stats.openEdges + ' open edges') + ' · ' + took;
}

function updateStats() {
  const stats = state.stats;
  if (!stats) return;
  const scale = state.sizeMM / Math.max(stats.size.x, stats.size.y, stats.size.z);
  const rows = [
    ['Vertices', formatCount(stats.vertices)],
    ['Triangles', formatCount(stats.triangles)],
    ['Watertight', stats.watertight ? 'yes' : 'no (' + stats.openEdges + ' open, ' + stats.nonManifoldEdges + ' non-manifold)'],
    ['Size', (stats.size.x * scale).toFixed(1) + ' x ' + (stats.size.y * scale).toFixed(1) + ' x ' + (stats.size.z * scale).toFixed(1) + ' mm']
  ];
  if (state.mode === 'photo' && state.info.coverage !== undefined && state.info.coverage !== null) {
    rows.push(['Subject', Math.round(state.info.coverage * 100) + '% of the photo']);
  }
  const dl = $('stats');
  dl.textContent = '';
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
}

function formatCount(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* ------------------------------------------------------------ panel wiring */

const reconstructInputs = ['resolution', 'tolerance', 'depth', 'detail', 'cut-front', 'cut-back', 'trim-left', 'trim-right', 'trim-top', 'trim-bottom'];

for (const id of reconstructInputs) {
  $(id).addEventListener('input', () => {
    updateLabels();
    scheduleRebuild();
  });
}

['mesh-cut-plane', 'mesh-cut-keep'].forEach((id) => {
  $(id).addEventListener('input', () => {
    updateLabels();
    applyMeshCut();
  });
});

['size', 'rot-x', 'rot-y', 'rot-z', 'brightness'].forEach((id) => {
  $(id).addEventListener('input', updateLabels);
});

$('size').addEventListener('input', () => {
  state.sizeMM = Number($('size').value);
  if (state.stats) updateStats();
});

['rot-x', 'rot-y', 'rot-z'].forEach((id) => {
  $(id).addEventListener('input', () => {
    state.rotation = {
      x: Number($('rot-x').value),
      y: Number($('rot-y').value),
      z: Number($('rot-z').value)
    };
    group.rotation.set(deg(state.rotation.x), deg(state.rotation.y), deg(state.rotation.z));
    requestRender();
  });
});

$('brightness').addEventListener('input', () => {
  state.brightness = Number($('brightness').value) / 100;
  applyColour();
});

document.querySelectorAll('#colour-mode button').forEach((button) => {
  button.addEventListener('click', () => {
    state.colourMode = button.dataset.mode;
    document.querySelectorAll('#colour-mode button').forEach((other) => other.classList.toggle('active', other === button));
    applyColour();
  });
});

$('solid-colour').addEventListener('input', () => {
  state.solid = $('solid-colour').value;
  applyColour();
});

/** Which material the current mesh and colour mode call for. */
function materialFor(mesh) {
  const brightness = state.brightness;
  if (state.colourMode === 'solid') {
    material.vertexColors = false;
    material.color.set(state.solid).multiplyScalar(brightness);
    material.needsUpdate = true;
    return material;
  }
  if (mesh && mesh.texture && mesh.uvs && photoMaterial.map) {
    photoMaterial.color.setRGB(brightness, brightness, brightness);
    return photoMaterial;
  }
  material.vertexColors = true;
  material.color.setRGB(brightness, brightness, brightness);
  material.needsUpdate = true;
  return material;
}

function applyColour() {
  if (meshObject) meshObject.material = materialFor(state.mesh);
  requestRender();
}
applyColour();

document.querySelectorAll('#pipeline-mode button').forEach((button) => {
  button.addEventListener('click', () => {
    const mode = button.dataset.pipeline;
    document.querySelectorAll('#pipeline-mode button').forEach((other) => other.classList.toggle('active', other === button));
    state.models.mode = mode;
    updateModelStatus();
    if (mode === 'models' && !state.models.ready) ensureModels();
    else if (state.bitmap) rebuild();
  });
});

async function ensureModels() {
  if (state.models.ready || state.models.loading) return;
  state.models.loading = true;
  state.models.error = null;
  updateModelStatus();
  try {
    await loadModel('rmbg', reportProgress);
    await loadModel(state.depthModel, reportProgress);
    state.models.ready = true;
    state.models.mode = 'models';
  } catch (error) {
    state.models.error = error.message;
    state.models.mode = 'builtin';
  }
  state.models.loading = false;
  updateModelStatus();
  if (state.models.ready && state.bitmap) rebuild();
}

function reportProgress({ kind, loaded, total }) {
  state.models.progress[kind] = { loaded, total };
  updateModelStatus();
}

function updateModelStatus() {
  paintVersion();
  const status = $('model-status');
  if (!status) return;
  if (state.models.loading) {
    const entries = Object.entries(state.models.progress);
    if (entries.length === 0) {
      status.textContent = 'Starting the download';
    } else {
      const [kind, value] = entries[entries.length - 1];
      const percent = Math.round((value.loaded / value.total) * 100);
      const label = MODELS[kind] ? MODELS[kind].label : kind;
      status.textContent = 'Downloading ' + label + ' ' + percent + '%';
    }
    status.className = 'model-status loading';
    return;
  }
  if (state.models.error) {
    status.textContent = 'Models unavailable: ' + state.models.error + '. Using the built-in method.';
    status.className = 'model-status error';
    return;
  }
  if (state.models.mode === 'models' && state.models.ready) {
    const provider = providerOf('rmbg') === 'webgpu' ? 'WebGPU' : 'CPU (WebAssembly)';
    status.textContent = 'Running ' + MODELS.rmbg.label + ' and ' + MODELS[state.depthModel].label + ' in this tab on ' + provider + '.';
    status.className = 'model-status ready';
  } else {
    status.textContent = 'Built-in method: background flood fill and a silhouette height field. No download.';
    status.className = 'model-status';
  }
}
updateModelStatus();
paintVersion();

$('depth-model').addEventListener('change', () => {
  state.depthModel = $('depth-model').value;
  state.models.ready = false;
  updateModelStatus();
  if (state.models.mode === 'models') ensureModels();
  else if (state.bitmap) rebuild();
});

$('reset-recon').addEventListener('click', () => {
  $('resolution').value = 320;
  $('tolerance').value = 34;
  $('depth').value = 55;
  $('detail').value = 35;
  $('cut-front').value = 100;
  $('cut-back').value = 100;
  ['trim-left', 'trim-right', 'trim-top', 'trim-bottom'].forEach((id) => { $(id).value = 0; });
  updateLabels();
  rebuild();
});

$('reset-cut').addEventListener('click', () => {
  $('cut-front').value = 100;
  $('cut-back').value = 100;
  ['trim-left', 'trim-right', 'trim-top', 'trim-bottom'].forEach((id) => { $(id).value = 0; });
  $('mesh-cut-plane').value = 100;
  updateLabels();
  if (state.mode === 'mesh') applyMeshCut();
  else rebuild();
});

$('reset-model').addEventListener('click', () => {
  $('rot-x').value = -10;
  $('rot-y').value = 25;
  $('rot-z').value = 0;
  state.rotation = { x: -10, y: 25, z: 0 };
  group.rotation.set(deg(-10), deg(25), deg(0));
  view.theta = 0.85;
  view.phi = 1.2;
  view.radius = 2.7;
  view.target.set(0, 0, 0);
  updateCamera();
  updateLabels();
});

function updateLabels() {
  const requested = Number($('resolution').value);
  const grid = Math.min(requested, MESH_LIMIT);
  $('resolution-value').textContent = requested + ' px' + (grid < requested ? ' · mesh ' + grid : '');
  $('tolerance-value').textContent = $('tolerance').value;
  $('depth-value').textContent = $('depth').value + '%';
  $('detail-value').textContent = $('detail').value + '%';
  $('cut-front-value').textContent = $('cut-front').value + '%';
  $('cut-back-value').textContent = $('cut-back').value + '%';
  $('trim-left-value').textContent = $('trim-left').value + '%';
  $('trim-right-value').textContent = $('trim-right').value + '%';
  $('trim-top-value').textContent = $('trim-top').value + '%';
  $('trim-bottom-value').textContent = $('trim-bottom').value + '%';
  $('size-value').textContent = $('size').value + ' mm';
  $('rot-x-value').textContent = $('rot-x').value + ' deg';
  $('rot-y-value').textContent = $('rot-y').value + ' deg';
  $('rot-z-value').textContent = $('rot-z').value + ' deg';
  $('brightness-value').textContent = $('brightness').value + '%';
  $('mesh-cut-plane-value').textContent = $('mesh-cut-plane').value + '%';
  $('mesh-note').hidden = state.mode !== 'mesh';
  $('photo-cut').hidden = state.mode === 'mesh';
  $('mesh-cut').hidden = state.mode !== 'mesh';
}
updateLabels();

/* ----------------------------------------------------------------- export */

function buildExportMesh() {
  const mesh = state.mesh;
  if (!mesh) return null;
  const stats = meshStats(mesh);
  const longest = Math.max(stats.size.x, stats.size.y, stats.size.z) || 1;
  const scale = state.sizeMM / longest;
  const rotated = transformMesh(mesh, {
    rotate: [deg(state.rotation.x), deg(state.rotation.y), deg(state.rotation.z)],
    scale
  });
  const rotatedStats = meshStats(rotated);
  return transformMesh(rotated, {
    translate: [
      -(rotatedStats.min.x + rotatedStats.max.x) / 2,
      -(rotatedStats.min.y + rotatedStats.max.y) / 2,
      -rotatedStats.min.z
    ]
  });
}

/** The mesh's texture as PNG bytes, for the GLB that carries it inside itself. */
function texturePngBytes(texture) {
  if (!texture) return null;
  const canvas = document.createElement('canvas');
  canvas.width = texture.width;
  canvas.height = texture.height;
  const context = canvas.getContext('2d');
  context.putImageData(new ImageData(new Uint8ClampedArray(texture.data), texture.width, texture.height), 0, 0);
  const url = canvas.toDataURL('image/png');
  const binary = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function exportFile(format) {
  const mesh = buildExportMesh();
  if (!mesh) return;
  const texturePng = format === 'glb' ? texturePngBytes(mesh.texture) : null;
  const out = exportMesh(mesh, format, { name: state.name || 'meshify', texturePng });
  const blob = new Blob([out.data], { type: out.mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = (state.name || 'meshify') + '.' + out.extension;
  link.click();
  URL.revokeObjectURL(url);
}

document.querySelectorAll('[data-export]').forEach((button) => {
  button.addEventListener('click', () => exportFile(button.dataset.export));
});

/* ------------------------------------------------------------- automation */

window.meshify = {
  state,
  view,
  look(theta, phi, radius) {
    view.theta = theta;
    view.phi = phi;
    if (radius) view.radius = radius;
    updateCamera();
    requestRender();
  },
  version: VERSION,
  loadSample,
  async loadUrl(url, name) {
    const response = await fetch(url, { cache: 'no-store' });
    const blob = await response.blob();
    const bitmap = await createImageBitmap(blob);
    state.name = name || 'photo';
    state.mode = 'photo';
    state.rawMesh = null;
    state.bitmap = bitmap;
    showResult();
    if (state.models.mode === 'models' && !state.models.ready && !state.models.loading) ensureModels();
    rebuild();
  },
  rebuild,
  loadMeshBytes,
  summary() {
    if (!state.mesh || !state.stats) return null;
    const stats = state.stats;
    return {
      name: state.name,
      mode: state.mode,
      coverage: state.info && state.info.coverage ? Math.round(state.info.coverage * 1000) / 1000 : null,
      vertices: stats.vertices,
      triangles: stats.triangles,
      watertight: stats.watertight,
      openEdges: stats.openEdges,
      size: stats.size,
      rebuildMs: Math.round(state.rebuildMs),
      sizeMM: state.sizeMM,
      colourMode: state.colourMode,
      textured: Boolean(state.mesh && state.mesh.texture && state.mesh.uvs),
      textureSize: state.mesh && state.mesh.texture ? state.mesh.texture.width + 'x' + state.mesh.texture.height : null,
      cleanup: state.result && state.result.maskInfo && state.result.maskInfo.cleanup ? state.result.maskInfo.cleanup : null,
      camera: camera.position.toArray().map((value) => Math.round(value * 1000) / 1000),
      theta: Math.round(view.theta * 1000) / 1000,
      radius: Math.round(view.radius * 1000) / 1000
    };
  },
  exportBytes(format) {
    const mesh = buildExportMesh();
    if (!mesh) return null;
    const texturePng = format === 'glb' ? texturePngBytes(mesh.texture) : null;
    const out = exportMesh(mesh, format, { name: state.name, texturePng });
    if (typeof out.data === 'string') return { format, length: out.data.length, head: out.data.slice(0, 40), data: out.data };
    const bytes = new Uint8Array(out.data);
    return {
      format,
      length: bytes.length,
      magic: Array.from(bytes.slice(0, 4)).map((byte) => byte.toString(16).padStart(2, '0')).join(' '),
      data: Array.from(bytes)
    };
  }
};

const params = new URLSearchParams(location.search);
if (params.get('sample')) loadSample(params.get('sample'));
