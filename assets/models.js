/**
 * The two models meshify runs in the tab.
 *
 * Both are ONNX and both run on the CPU through WebAssembly, so there is no
 * upload, no key and no server. They are fetched once, then cached by the
 * browser; the sizes below are the real download sizes.
 */

import * as ort from '../vendor/ort/ort.wasm.min.mjs?v=1.4.0';

export const VERSION = '1.0.0';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

export const MODELS = {
  rmbg: {
    id: 'rmbg-1.4',
    label: 'BRIA RMBG-1.4',
    purpose: 'subject mask',
    url: 'models/rmbg-1.4-quantized.onnx?v=1.4.0',
    bytes: 44403226,
    licence: 'BRIA RMBG 1.4 licence, free for non-commercial use',
    inputSize: 1024,
    mean: 0.5,
    std: 1.0,
    sigmoid: false,
    note: 'General background removal, much better on objects than MODNet. Non-commercial licence: commercial use needs a licence from BRIA.'
  },
  depthBase: {
    id: 'depth-anything-v2-base',
    label: 'Depth Anything V2 Base',
    purpose: 'monocular depth',
    url: 'models/depth-anything-v2-base-q4f16.onnx?v=1.4.0',
    bytes: 72484282,
    licence: 'Apache-2.0',
    inputSize: 518,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    note: 'Apache-2.0, 72 MB, q4f16 quantised.'
  },
  depth: {
    id: 'depth-anything-v2-small',
    label: 'Depth Anything V2 Small',
    purpose: 'monocular depth',
    url: 'models/depth-anything-v2-small.onnx?v=1.4.0',
    bytes: 27258801,
    licence: 'Apache-2.0',
    inputSize: 518,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    note: 'Apache-2.0, 26 MB. Relative depth, normalised per image.'
  }
};

const sessions = new Map();
const providers = new Map();

export function providerOf(kind) {
  return providers.get(kind) || null;
}

export function hasWebGPU() {
  return Boolean(navigator.gpu);
}

/** Fetch a model with progress, then create the session. */
export async function loadModel(kind, onProgress) {
  const spec = MODELS[kind];
  if (!spec) throw new Error('Unknown model: ' + kind);
  if (sessions.has(kind)) return sessions.get(kind);

  const response = await fetch(spec.url, { cache: 'force-cache' });
  if (!response.ok) throw new Error('Could not download ' + spec.label + ' (HTTP ' + response.status + ').');
  const total = Number(response.headers.get('content-length')) || spec.bytes;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (onProgress) onProgress({ kind, loaded: received, total });
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  const created = await createSession(bytes);
  const session = created.session;
  const provider = created.provider;
  providers.set(kind, provider);
  sessions.set(kind, session);
  return session;
}

async function createSession(bytes) {
  if (navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const session = await Promise.race([
          ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' }),
          new Promise((resolve, reject) => setTimeout(() => reject(new Error('webgpu init timeout')), 12000))
        ]);
        return { session, provider: 'webgpu' };
      }
    } catch (error) {
      // fall through to wasm
    }
  }
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  return { session, provider: 'wasm' };
}

export function isLoaded(kind) {
  return sessions.has(kind);
}

export function describe(kind) {
  const spec = MODELS[kind];
  if (!spec) return '';
  return spec.label + ' (' + spec.licence + ', ' + formatBytes(spec.bytes) + ')';
}

function formatBytes(value) {
  if (value < 1024 * 1024) return (value / 1024).toFixed(0) + ' KB';
  return (value / 1024 / 1024).toFixed(1) + ' MB';
}

/* --------------------------------------------------------- preprocessing */

function drawToArray(image, size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  const source = document.createElement('canvas');
  source.width = image.width;
  source.height = image.height;
  const sourceContext = source.getContext('2d');
  const data = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  sourceContext.putImageData(data, 0, 0);

  // Letterbox: keep the aspect ratio, fill the rest with mid grey.
  const scale = Math.min(size / image.width, size / image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const x = Math.round((size - width) / 2);
  const y = Math.round((size - height) / 2);
  context.fillStyle = 'rgb(127,127,127)';
  context.fillRect(0, 0, size, size);
  context.drawImage(source, x, y, width, height);
  return { pixels: context.getImageData(0, 0, size, size), box: { x, y, width, height, scale } };
}

function toTensor(pixels, mean, std) {
  const { width, height, data } = pixels;
  const tensor = new Float32Array(3 * width * height);
  const meanArray = Array.isArray(mean) ? mean : [mean, mean, mean];
  const stdArray = Array.isArray(std) ? std : [std, std, std];
  for (let i = 0, p = 0; i < width * height; i += 1, p += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      const value = data[p + channel] / 255;
      tensor[channel * width * height + i] = (value - meanArray[channel]) / stdArray[channel];
    }
  }
  return new ort.Tensor('float32', tensor, [1, 3, height, width]);
}

/** Bilinear sample of a single channel map, from its own size to a target size. */
export function resampleMap(values, width, height, targetWidth, targetHeight) {
  const out = new Float32Array(targetWidth * targetHeight);
  for (let y = 0; y < targetHeight; y += 1) {
    const sy = (y + 0.5) * (height / targetHeight) - 0.5;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < targetWidth; x += 1) {
      const sx = (x + 0.5) * (width / targetWidth) - 0.5;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const top = values[y0 * width + x0] * (1 - fx) + values[y0 * width + x1] * fx;
      const bottom = values[y1 * width + x0] * (1 - fx) + values[y1 * width + x1] * fx;
      out[y * targetWidth + x] = top * (1 - fy) + bottom * fy;
    }
  }
  return out;
}

function firstOutput(results) {
  const names = Object.keys(results);
  if (names.length === 0) throw new Error('The model returned nothing.');
  return results[names[0]];
}

/* -------------------------------------------------------------- inference */

/** Alpha matte for the subject, in the image's own size, 0 to 1. */
export async function segmentAlpha(session, image, kind = 'segmentation') {
  const spec = MODELS[kind];
  const size = spec.inputSize;
  const { pixels, box } = drawToArray(image, size);
  const tensor = toTensor(pixels, spec.mean, spec.std);
  const inputName = session.inputNames[0];
  const results = await session.run({ [inputName]: tensor });
  const output = firstOutput(results);
  const dims = output.dims;
  const mapHeight = dims[dims.length - 2];
  const mapWidth = dims[dims.length - 1];
  const raw = output.data;
  const crop = new Float32Array(box.width * box.height);
  for (let y = 0; y < box.height; y += 1) {
    for (let x = 0; x < box.width; x += 1) {
      let value = raw[(y + box.y) * mapWidth + (x + box.x)];
      if (spec.sigmoid) value = 1 / (1 + Math.exp(-value));
      crop[y * box.width + x] = Math.max(0, Math.min(1, value));
    }
  }
  return resampleMap(crop, box.width, box.height, image.width, image.height);
}

/** Depth in the image's own size, normalised to 0..1 where 1 is nearest. */
export async function estimateDepth(session, image) {
  const size = MODELS.depth.inputSize;
  const { pixels, box } = drawToArray(image, size);
  const tensor = toTensor(pixels, MODELS.depth.mean, MODELS.depth.std);
  const inputName = session.inputNames[0];
  const results = await session.run({ [inputName]: tensor });
  const output = firstOutput(results);
  const dims = output.dims;
  const mapHeight = dims[dims.length - 2];
  const mapWidth = dims[dims.length - 1];
  const raw = output.data;

  const crop = new Float32Array(box.width * box.height);
  let min = Infinity;
  let max = -Infinity;
  for (let y = 0; y < box.height; y += 1) {
    for (let x = 0; x < box.width; x += 1) {
      const value = raw[(y + box.y) * mapWidth + (x + box.x)];
      crop[y * box.width + x] = value;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  const range = max - min || 1;
  for (let i = 0; i < crop.length; i += 1) crop[i] = (crop[i] - min) / range;
  return resampleMap(crop, box.width, box.height, image.width, image.height);
}

/** What the loaded sessions expect, for the UI and for debugging. */
export function describeSession(kind) {
  const session = sessions.get(kind);
  if (!session) return null;
  return { inputs: session.inputNames, outputs: session.outputNames };
}
