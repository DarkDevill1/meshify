/**
 * Mesh exporters: OBJ, binary STL and GLB. No dependencies, no renderer.
 * Positions are written exactly as they are in the mesh, so the caller decides
 * the unit (meshify builds in millimetres before export).
 */

export const VERSION = '1.0.0';

function triangleNormals(positions, indices) {
  const normals = new Float32Array(indices.length);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const abx = positions[ib] - positions[ia];
    const aby = positions[ib + 1] - positions[ia + 1];
    const abz = positions[ib + 2] - positions[ia + 2];
    const acx = positions[ic] - positions[ia];
    const acy = positions[ic + 1] - positions[ia + 1];
    const acz = positions[ic + 2] - positions[ia + 2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[i] = nx / length;
    normals[i + 1] = ny / length;
    normals[i + 2] = nz / length;
  }
  return normals;
}

const round = (value) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/**
 * Wavefront OBJ with per-vertex colour, the widely supported `v x y z r g b`
 * extension that MeshLab, Blender and most slicers read, plus the photo's
 * texture coordinates so a tool that does load a texture lines it up.
 */
export function toOBJ(mesh, options = {}) {
  const name = options.name || 'meshify';
  const positions = mesh.positions;
  const colors = mesh.colors;
  const uvs = mesh.uvs;
  const indices = mesh.indices;
  const lines = [];
  lines.push('# ' + name + ' - built with meshify, units: millimetres');
  lines.push('# ' + positions.length / 3 + ' vertices, ' + indices.length / 3 + ' triangles');
  if (uvs) lines.push('# vt are texture coordinates into the photo; save the PNG next to this file to use them');
  lines.push('o ' + name.replace(/[^\w.-]+/g, '_'));

  for (let i = 0; i < positions.length; i += 3) {
    const c = i;
    const colour = colors && colors.length >= i + 3
      ? ' ' + round(colors[c]) + ' ' + round(colors[c + 1]) + ' ' + round(colors[c + 2])
      : '';
    lines.push('v ' + round(positions[i]) + ' ' + round(positions[i + 1]) + ' ' + round(positions[i + 2]) + colour);
  }

  if (uvs) {
    for (let i = 0; i < uvs.length; i += 2) {
      // OBJ counts v up from the bottom, the texture counts it down from the top.
      lines.push('vt ' + round(uvs[i]) + ' ' + round(1 - uvs[i + 1]));
    }
  }

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] + 1;
    const b = indices[i + 1] + 1;
    const c = indices[i + 2] + 1;
    lines.push(uvs ? 'f ' + a + '/' + a + ' ' + b + '/' + b + ' ' + c + '/' + c : 'f ' + a + ' ' + b + ' ' + c);
  }
  lines.push('');
  return lines.join('\n');
}

/** Binary STL: 80 byte header, triangle count, then 50 bytes per triangle. */
export function toSTL(mesh, options = {}) {
  const positions = mesh.positions;
  const indices = mesh.indices;
  const triangles = indices.length / 3;
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  const header = options.name ? options.name.slice(0, 79) : 'meshify binary STL';
  for (let i = 0; i < Math.min(80, header.length); i += 1) view.setUint8(i, header.charCodeAt(i) & 0x7f);
  view.setUint32(80, triangles, true);

  const normals = triangleNormals(positions, indices);
  let offset = 84;
  for (let i = 0, t = 0; i < indices.length; i += 3, t += 1) {
    view.setFloat32(offset, normals[i], true);
    view.setFloat32(offset + 4, normals[i + 1], true);
    view.setFloat32(offset + 8, normals[i + 2], true);
    offset += 12;
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const base = indices[i + vertex] * 3;
      view.setFloat32(offset, positions[base], true);
      view.setFloat32(offset + 4, positions[base + 1], true);
      view.setFloat32(offset + 8, positions[base + 2], true);
      offset += 12;
    }
    view.setUint16(offset, 0, true);
    offset += 2;
  }
  return buffer;
}

/**
 * GLB: one mesh, one primitive, positions, normals, texture coordinates, 32 bit
 * indices and, when the caller supplies it, the photo itself embedded as the
 * base colour texture. A textured GLB is one file that opens with its colours
 * in Blender, Windows 3D Viewer or any glTF viewer; without a texture the
 * colours ride along as vertex colours instead.
 */
export function toGLB(mesh, options = {}) {
  const positions = mesh.positions;
  const normals = mesh.normals;
  const colors = mesh.colors;
  const uvs = mesh.uvs && mesh.uvs.length === (positions.length / 3) * 2 ? mesh.uvs : null;
  const indices = mesh.indices;
  const vertexCount = positions.length / 3;
  const texturePng = options.texturePng || null;
  const textured = Boolean(texturePng && uvs);

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[i + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }

  const positionBytes = positions.byteLength;
  const normalBytes = normals ? normals.byteLength : 0;
  // With a texture the colour comes from the image; carrying vertex colours too
  // would multiply the two and darken the model.
  const colourBytes = colors && !textured ? colors.byteLength : 0;
  const uvBytes = uvs ? uvs.byteLength : 0;
  const indexBytes = indices.byteLength;
  const imageBytes = textured ? texturePng.byteLength : 0;

  const binLength = positionBytes + normalBytes + colourBytes + uvBytes + indexBytes + imageBytes;
  const binPadded = (binLength + 3) & ~3;
  const bin = new Uint8Array(binPadded);
  let cursor = 0;
  bin.set(new Uint8Array(positions.buffer, positions.byteOffset, positionBytes), cursor);
  const positionView = { offset: cursor, length: positionBytes };
  cursor += positionBytes;
  let normalView = null;
  if (normalBytes) {
    bin.set(new Uint8Array(normals.buffer, normals.byteOffset, normalBytes), cursor);
    normalView = { offset: cursor, length: normalBytes };
    cursor += normalBytes;
  }
  let colourView = null;
  if (colourBytes) {
    bin.set(new Uint8Array(colors.buffer, colors.byteOffset, colourBytes), cursor);
    colourView = { offset: cursor, length: colourBytes };
    cursor += colourBytes;
  }
  let uvView = null;
  if (uvBytes) {
    bin.set(new Uint8Array(uvs.buffer, uvs.byteOffset, uvBytes), cursor);
    uvView = { offset: cursor, length: uvBytes };
    cursor += uvBytes;
  }
  bin.set(new Uint8Array(indices.buffer, indices.byteOffset, indexBytes), cursor);
  const indexView = { offset: cursor, length: indexBytes };
  cursor += indexBytes;
  let imageView = null;
  if (imageBytes) {
    bin.set(texturePng, cursor);
    imageView = { offset: cursor, length: imageBytes };
    cursor += imageBytes;
  }

  const bufferViews = [
    { buffer: 0, byteOffset: positionView.offset, byteLength: positionView.length, target: 34962 }
  ];
  const accessors = [
    {
      bufferView: 0,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
      min: [round(min[0]), round(min[1]), round(min[2])],
      max: [round(max[0]), round(max[1]), round(max[2])]
    }
  ];
  const attributes = { POSITION: 0 };

  if (normalView) {
    bufferViews.push({ buffer: 0, byteOffset: normalView.offset, byteLength: normalView.length, target: 34962 });
    attributes.NORMAL = accessors.length;
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: vertexCount, type: 'VEC3' });
  }
  if (colourView) {
    bufferViews.push({ buffer: 0, byteOffset: colourView.offset, byteLength: colourView.length, target: 34962 });
    attributes.COLOR_0 = accessors.length;
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: vertexCount, type: 'VEC3' });
  }
  if (uvView) {
    bufferViews.push({ buffer: 0, byteOffset: uvView.offset, byteLength: uvView.length, target: 34962 });
    attributes.TEXCOORD_0 = accessors.length;
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: vertexCount, type: 'VEC2' });
  }
  bufferViews.push({ buffer: 0, byteOffset: indexView.offset, byteLength: indexView.length, target: 34963 });
  const indexAccessor = accessors.length;
  accessors.push({ bufferView: bufferViews.length - 1, componentType: 5125, count: indices.length, type: 'SCALAR' });

  const primitive = { attributes, indices: indexAccessor, mode: 4 };
  const gltf = {
    asset: { version: '2.0', generator: 'meshify ' + VERSION },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: options.name || 'meshify' }],
    meshes: [{ name: options.name || 'meshify', primitives: [primitive] }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: binPadded }]
  };

  if (textured) {
    bufferViews.push({ buffer: 0, byteOffset: imageView.offset, byteLength: imageView.length });
    gltf.images = [{ bufferView: bufferViews.length - 1, mimeType: 'image/png', name: 'photo' }];
    gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }];
    gltf.textures = [{ sampler: 0, source: 0 }];
    gltf.materials = [{
      name: 'photo',
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.62 },
      doubleSided: false
    }];
    primitive.material = 0;
  }

  let json = JSON.stringify(gltf);
  while (json.length % 4 !== 0) json += ' ';
  const jsonBytes = new TextEncoder().encode(json);

  const total = 12 + 8 + jsonBytes.length + 8 + binPadded;
  const out = new ArrayBuffer(total);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);

  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);

  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(jsonBytes, 20);

  const binStart = 20 + jsonBytes.length;
  view.setUint32(binStart, binPadded, true);
  view.setUint32(binStart + 4, 0x004e4942, true);
  bytes.set(bin, binStart + 8);

  return out;
}

export function exportMesh(mesh, format, options = {}) {
  if (format === 'obj') return { data: toOBJ(mesh, options), mime: 'text/plain', extension: 'obj' };
  if (format === 'stl') return { data: toSTL(mesh, options), mime: 'model/stl', extension: 'stl' };
  if (format === 'glb') return { data: toGLB(mesh, options), mime: 'model/gltf-binary', extension: 'glb' };
  throw new Error('Unknown export format: ' + format);
}
