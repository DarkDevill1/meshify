/**
 * Mesh in, mesh out: read a GLB or an OBJ produced by another tool, and cut a
 * closed mesh with a plane while keeping the result closed.
 *
 * The parsers are deliberately small: they read positions, colours and
 * triangles, which is all the editor needs.
 */

export const VERSION = '1.0.0';

/* ------------------------------------------------------------- importers */

export function parseGLB(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('Not a GLB file: the magic is missing.');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error('Only glTF 2 GLB files are supported, this one is version ' + version + '.');
  const total = view.getUint32(8, true);
  const jsonLength = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
  const binStart = 20 + jsonLength;
  const binLength = view.getUint32(binStart, true);
  const bin = new Uint8Array(buffer, binStart + 8, binLength);

  const primitive = json.meshes && json.meshes[0] && json.meshes[0].primitives && json.meshes[0].primitives[0];
  if (!primitive) throw new Error('This GLB has no mesh in it.');

  const readAccessor = (index) => {
    const accessor = json.accessors[index];
    const bufferView = json.bufferViews[accessor.bufferView];
    const offset = (bufferView.byteOffset || 0) + (accessor.byteOffset || 0);
    const componentSize = accessor.componentType === 5126 ? 4 : accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 ? 2 : 1;
    const components = accessor.type === 'VEC3' ? 3 : accessor.type === 'VEC2' ? 2 : accessor.type === 'VEC4' ? 4 : 1;
    const count = accessor.count * components;
    let values;
    if (accessor.componentType === 5126) {
      values = new Float32Array(count);
      const source = new DataView(bin.buffer, bin.byteOffset + offset, count * 4);
      for (let i = 0; i < count; i += 1) values[i] = source.getFloat32(i * 4, true);
    } else if (accessor.componentType === 5125) {
      values = new Uint32Array(count);
      const source = new DataView(bin.buffer, bin.byteOffset + offset, count * 4);
      for (let i = 0; i < count; i += 1) values[i] = source.getUint32(i * 4, true);
    } else if (accessor.componentType === 5123) {
      values = new Uint16Array(count);
      const source = new DataView(bin.buffer, bin.byteOffset + offset, count * 2);
      for (let i = 0; i < count; i += 1) values[i] = source.getUint16(i * 2, true);
    } else {
      throw new Error('Unsupported accessor component type ' + accessor.componentType + '.');
    }
    return { values, components, count: accessor.count };
  };

  const position = readAccessor(primitive.attributes.POSITION);
  const colour = primitive.attributes.COLOR_0 !== undefined ? readAccessor(primitive.attributes.COLOR_0) : null;
  const index = primitive.indices !== undefined ? readAccessor(primitive.indices) : null;
  const vertexCount = position.count;
  const colors = new Float32Array(vertexCount * 3).fill(0.8);
  if (colour) {
    const components = colour.components;
    for (let i = 0; i < vertexCount; i += 1) {
      colors[i * 3] = colour.values[i * components];
      colors[i * 3 + 1] = colour.values[i * components + 1];
      colors[i * 3 + 2] = colour.values[i * components + 2];
    }
  }
  const indices = index
    ? Uint32Array.from(index.values)
    : Uint32Array.from({ length: vertexCount }, (_, i) => i);
  if (indices.length % 3 !== 0) throw new Error('The GLB index count is not a multiple of three.');

  return {
    positions: Float32Array.from(position.values),
    colors,
    indices,
    name: (json.meshes[0].name || 'mesh').toString()
  };
}

export function parseOBJ(text) {
  const positions = [];
  const colors = [];
  const indices = [];
  let hasColour = false;
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('v ')) {
      const parts = line.trim().split(/\s+/);
      positions.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
      if (parts.length >= 7) {
        hasColour = true;
        colors.push(Number(parts[4]), Number(parts[5]), Number(parts[6]));
      } else {
        colors.push(0.8, 0.8, 0.8);
      }
    } else if (line.startsWith('f ')) {
      const parts = line.trim().split(/\s+/).slice(1);
      const face = parts.map((part) => Number(part.split('/')[0]) - 1);
      for (let i = 1; i + 1 < face.length; i += 1) {
        indices.push(face[0], face[i], face[i + 1]);
      }
    }
  }
  if (positions.length === 0) throw new Error('This OBJ has no vertices in it.');
  return {
    positions: Float32Array.from(positions),
    colors: Float32Array.from(colors),
    indices: Uint32Array.from(indices),
    name: 'mesh',
    hasColour
  };
}

export function meshFromRaw(raw) {
  const positions = raw.positions;
  const indices = raw.indices && raw.indices.length ? raw.indices : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
  return {
    positions,
    colors: raw.colors && raw.colors.length ? raw.colors : new Float32Array(positions.length).fill(0.8),
    indices,
    normals: computeNormals(positions, indices),
    stats: { vertices: positions.length / 3, triangles: indices.length / 3, boundaryEdges: 0 }
  };
}

export function computeNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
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
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
    normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
    normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }
  return normals;
}

/* ------------------------------------------------------------------ clip */

/**
 * Cut a closed mesh with a plane and cap the hole.
 * axis: 0, 1 or 2. keep: 'below' keeps the side where coordinate <= position.
 */
export function clipMesh(mesh, { axis = 2, position = 0, keep = 'below' } = {}) {
  const positions = mesh.positions;
  const colors = mesh.colors || new Float32Array(positions.length).fill(0.8);
  const indices = mesh.indices;
  const direction = keep === 'below' ? 1 : -1;

  const outPositions = [];
  const outColors = [];
  const outIndices = [];
  const segments = [];
  const cache = new Map();

  const distance = (vertex) => direction * (positions[vertex * 3 + axis] - position);

  const addVertex = (x, y, z, r, g, b) => {
    outPositions.push(x, y, z);
    outColors.push(r, g, b);
    return outPositions.length / 3 - 1;
  };

  const addIntersection = (a, b) => {
    const da = distance(a);
    const db = distance(b);
    const t = da / (da - db || 1e-9);
    const x = positions[a * 3] + (positions[b * 3] - positions[a * 3]) * t;
    const y = positions[a * 3 + 1] + (positions[b * 3 + 1] - positions[a * 3 + 1]) * t;
    const z = positions[a * 3 + 2] + (positions[b * 3 + 2] - positions[a * 3 + 2]) * t;
    const key = [x, y, z].map((value) => Math.round(value * 1e5)).join(':');
    if (cache.has(key)) return cache.get(key);
    const r = colors[a * 3] + (colors[b * 3] - colors[a * 3]) * t;
    const g = colors[a * 3 + 1] + (colors[b * 3 + 1] - colors[a * 3 + 1]) * t;
    const bl = colors[a * 3 + 2] + (colors[b * 3 + 2] - colors[a * 3 + 2]) * t;
    const index = addVertex(x, y, z, r, g, bl);
    cache.set(key, index);
    return index;
  };

  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [indices[i], indices[i + 1], indices[i + 2]];
    const distances = triangle.map(distance);
    const inside = distances.map((value) => value <= 0);
    const insideCount = inside.filter(Boolean).length;

    if (insideCount === 3) {
      const a = addVertex(positions[triangle[0] * 3], positions[triangle[0] * 3 + 1], positions[triangle[0] * 3 + 2], colors[triangle[0] * 3], colors[triangle[0] * 3 + 1], colors[triangle[0] * 3 + 2]);
      const b = addVertex(positions[triangle[1] * 3], positions[triangle[1] * 3 + 1], positions[triangle[1] * 3 + 2], colors[triangle[1] * 3], colors[triangle[1] * 3 + 1], colors[triangle[1] * 3 + 2]);
      const c = addVertex(positions[triangle[2] * 3], positions[triangle[2] * 3 + 1], positions[triangle[2] * 3 + 2], colors[triangle[2] * 3], colors[triangle[2] * 3 + 1], colors[triangle[2] * 3 + 2]);
      outIndices.push(a, b, c);
      continue;
    }
    if (insideCount === 0) continue;

    // Walk the triangle and build the clipped polygon.
    const polygon = [];
    const crossings = [];
    for (let edge = 0; edge < 3; edge += 1) {
      const current = triangle[edge];
      const next = triangle[(edge + 1) % 3];
      const currentInside = inside[edge];
      const nextInside = inside[(edge + 1) % 3];
      if (currentInside) {
        polygon.push(addVertex(
          positions[current * 3], positions[current * 3 + 1], positions[current * 3 + 2],
          colors[current * 3], colors[current * 3 + 1], colors[current * 3 + 2]
        ));
      }
      if (currentInside !== nextInside) {
        const point = addIntersection(current, next);
        polygon.push(point);
        crossings.push(point);
      }
    }
    for (let k = 1; k + 1 < polygon.length; k += 1) {
      outIndices.push(polygon[0], polygon[k], polygon[k + 1]);
    }
    if (crossings.length === 2) segments.push(crossings);
  }

  // Cap the hole: join the cut segments into loops and triangulate them.
  const cap = buildCap(segments, outPositions, axis, keep === 'above');
  for (const triangle of cap.triangles) outIndices.push(triangle[0], triangle[1], triangle[2]);

  // Weld vertices that sit on the same point so the result stays closed.
  const welded = weld(outPositions, outColors, outIndices);

  const positionsArray = welded.positions;
  const colorsArray = welded.colors;
  const indicesArray = welded.indices;
  return {
    positions: positionsArray,
    colors: colorsArray,
    indices: indicesArray,
    normals: computeNormals(positionsArray, indicesArray),
    stats: { vertices: positionsArray.length / 3, triangles: indicesArray.length / 3, boundaryEdges: 0 },
    clip: { segments: segments.length, loops: cap.loops, capped: cap.failed === 0, failedLoops: cap.failed }
  };
}

function buildCap(segments, positions, axis, flip) {
  if (segments.length === 0) return { triangles: [], loops: 0, failed: 0 };
  // Undirected adjacency: a cut segment joins two points whatever order the
  // two triangles that produced it walked their edges in.
  const neighbours = new Map();
  const link = (a, b) => {
    if (!neighbours.has(a)) neighbours.set(a, []);
    neighbours.get(a).push(b);
  };
  for (const [a, b] of segments) {
    if (a === b) continue;
    link(a, b);
    link(b, a);
  }

  const usedEdges = new Set();
  const edgeKey = (a, b) => (a < b ? a + ':' + b : b + ':' + a);
  const loops = [];
  for (const [start] of neighbours) {
    const loop = [start];
    let current = start;
    let previous = -1;
    for (let guard = 0; guard < segments.length + 4; guard += 1) {
      const candidates = (neighbours.get(current) || []).filter((index) => index !== previous && !usedEdges.has(edgeKey(current, index)));
      if (candidates.length === 0) break;
      const next = candidates[0];
      usedEdges.add(edgeKey(current, next));
      if (next === start) break;
      loop.push(next);
      previous = current;
      current = next;
    }
    if (loop.length >= 3) loops.push(loop);
  }

  const triangles = [];
  let failed = 0;
  const axes = [0, 1, 2].filter((value) => value !== axis);
  for (const loop of loops) {
    const points = loop.map((index) => [positions[index * 3 + axes[0]], positions[index * 3 + axes[1]]]);
    const faces = earClip(points);
    if (!faces) {
      failed += 1;
      continue;
    }
    for (const [a, b, c] of faces) {
      const ia = loop[a];
      const ib = loop[b];
      const ic = loop[c];
      if (ia === ib || ib === ic || ia === ic) continue;
      if (flip) triangles.push([ia, ic, ib]);
      else triangles.push([ia, ib, ic]);
    }
  }
  return { triangles, loops: loops.length, failed };
}

/** Merge vertices that share a position, so the surface stays edge-connected. */
export function weld(positions, colors, indices) {
  const map = new Map();
  const outPositions = [];
  const outColors = [];
  const remap = new Uint32Array(positions.length / 3);
  for (let i = 0; i < positions.length; i += 3) {
    const key = [positions[i], positions[i + 1], positions[i + 2]].map((value) => Math.round(value * 1e5)).join(':');
    if (map.has(key)) {
      remap[i / 3] = map.get(key);
      continue;
    }
    const index = outPositions.length / 3;
    map.set(key, index);
    remap[i / 3] = index;
    outPositions.push(positions[i], positions[i + 1], positions[i + 2]);
    outColors.push(colors[i], colors[i + 1], colors[i + 2]);
  }
  const outIndices = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]];
    const b = remap[indices[i + 1]];
    const c = remap[indices[i + 2]];
    if (a === b || b === c || a === c) continue;
    outIndices.push(a, b, c);
  }
  return {
    positions: new Float32Array(outPositions),
    colors: new Float32Array(outColors),
    indices: Uint32Array.from(outIndices)
  };
}

/** Ear clipping for a simple polygon in 2D. Returns index triples or null. */
export function earClip(points) {
  const count = points.length;
  if (count < 3) return null;
  const indices = Array.from({ length: count }, (_, i) => i);
  const area = signedArea(points);
  if (Math.abs(area) < 1e-9) return null;
  if (area < 0) indices.reverse();

  const triangles = [];
  let guard = 0;
  while (indices.length > 3 && guard < count * count) {
    guard += 1;
    let clipped = false;
    for (let i = 0; i < indices.length; i += 1) {
      const prev = indices[(i - 1 + indices.length) % indices.length];
      const current = indices[i];
      const following = indices[(i + 1) % indices.length];
      if (!isConvex(points[prev], points[current], points[following])) continue;
      let contains = false;
      for (const other of indices) {
        if (other === prev || other === current || other === following) continue;
        if (pointInTriangle(points[other], points[prev], points[current], points[following])) {
          contains = true;
          break;
        }
      }
      if (contains) continue;
      triangles.push([prev, current, following]);
      indices.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) return null;
  }
  if (indices.length === 3) triangles.push([indices[0], indices[1], indices[2]]);
  return triangles;
}

function signedArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

function isConvex(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;
}

function pointInTriangle(p, a, b, c) {
  const d1 = sign(p, a, b);
  const d2 = sign(p, b, c);
  const d3 = sign(p, c, a);
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNegative && hasPositive);
}

function sign(p, a, b) {
  return (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]);
}
