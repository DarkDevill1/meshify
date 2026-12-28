/**
 * Photo to mesh, on the device.
 *
 * One photo gives one viewpoint, so this does not invent the sides you cannot
 * see. It separates the subject from the background, turns the silhouette and
 * the shading into a height field, and builds a closed shell with real
 * thickness around it. Every step is a plain function over typed arrays.
 */

export const VERSION = '1.1.0';

/* ---------------------------------------------------------------- images */

/** Box-average downscale so a phone photo becomes a workable grid. */
export function resizeImage(source, maxSize = 220) {
  const { width, height, data } = source;
  const scale = Math.min(1, maxSize / Math.max(width, height));
  if (scale >= 1) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let y = 0; y < outHeight; y += 1) {
    const y0 = Math.floor(y / scale);
    const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((y + 1) / scale)));
    for (let x = 0; x < outWidth; x += 1) {
      const x0 = Math.floor(x / scale);
      const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((x + 1) / scale)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        for (let sx = x0; sx < x1; sx += 1) {
          const index = (sy * width + sx) * 4;
          r += data[index];
          g += data[index + 1];
          b += data[index + 2];
          a += data[index + 3];
          count += 1;
        }
      }
      const target = (y * outWidth + x) * 4;
      out[target] = r / count;
      out[target + 1] = g / count;
      out[target + 2] = b / count;
      out[target + 3] = a / count;
    }
  }
  return { width: outWidth, height: outHeight, data: out };
}

export function luminance(source) {
  const { width, height, data } = source;
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = (0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]) / 255;
  }
  return out;
}

/* ---------------------------------------------------------- segmentation */

/**
 * Separate the subject from the background: sample the border, flood the
 * background colour inward from the edges, keep the largest blob and fill its
 * holes.
 */
export function segment(source, options = {}) {
  const { width, height, data } = source;
  const total = width * height;
  const tolerance = options.tolerance === undefined ? 34 : options.tolerance;
  const background = options.background || estimateBackground(source);
  const mask = new Uint8Array(total);

  const isBackgroundColour = (index) => {
    const p = index * 4;
    const dr = Math.abs(data[p] - background[0]);
    const dg = Math.abs(data[p + 1] - background[1]);
    const db = Math.abs(data[p + 2] - background[2]);
    const da = Math.abs(data[p + 3] - 255);
    return Math.max(dr, dg, db) <= tolerance && da <= 8;
  };

  const backgroundMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const seed = (index) => {
    if (backgroundMask[index] || !isBackgroundColour(index)) return;
    backgroundMask[index] = 1;
    queue[tail] = index;
    tail += 1;
  };

  for (let x = 0; x < width; x += 1) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    seed(y * width);
    seed(y * width + width - 1);
  }

  while (head < tail) {
    const index = queue[head];
    head += 1;
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) seed(index - 1);
    if (x < width - 1) seed(index + 1);
    if (y > 0) seed(index - width);
    if (y < height - 1) seed(index + width);
  }

  for (let i = 0; i < total; i += 1) mask[i] = backgroundMask[i] ? 0 : 1;

  // Fill holes: anything not reachable from the border through non-subject
  // pixels belongs to the subject.
  const reachable = new Uint8Array(total);
  head = 0;
  tail = 0;
  const seedHole = (index) => {
    if (reachable[index] || mask[index]) return;
    reachable[index] = 1;
    queue[tail] = index;
    tail += 1;
  };
  for (let x = 0; x < width; x += 1) {
    seedHole(x);
    seedHole((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    seedHole(y * width);
    seedHole(y * width + width - 1);
  }
  while (head < tail) {
    const index = queue[head];
    head += 1;
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) seedHole(index - 1);
    if (x < width - 1) seedHole(index + 1);
    if (y > 0) seedHole(index - width);
    if (y < height - 1) seedHole(index + width);
  }
  for (let i = 0; i < total; i += 1) {
    if (!mask[i] && !reachable[i]) mask[i] = 1;
  }

  keepLargestComponent(mask, width, height);
  if (options.smooth) {
    smoothMask(mask, width, height, 1);
    smoothMask(mask, width, height, 1);
  }

  let coverage = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      coverage += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }

  return {
    mask,
    width,
    height,
    background,
    tolerance,
    coverage: total ? coverage / total : 0,
    bbox: x1 >= 0 ? { x0, y0, x1, y1, width: x1 - x0 + 1, height: y1 - y0 + 1 } : null
  };
}

export function estimateBackground(source) {
  const { width, height, data } = source;
  const samples = [[], [], []];
  const ring = 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x >= ring && x < width - ring && y >= ring && y < height - ring) continue;
      const p = (y * width + x) * 4;
      samples[0].push(data[p]);
      samples[1].push(data[p + 1]);
      samples[2].push(data[p + 2]);
    }
  }
  return samples.map((channel) => {
    channel.sort((a, b) => a - b);
    return channel.length ? channel[Math.floor(channel.length / 2)] : 255;
  });
}

function keepLargestComponent(mask, width, height) {
  const labels = new Int32Array(mask.length).fill(-1);
  const queue = new Int32Array(mask.length);
  let best = -1;
  let bestSize = 0;
  let label = 0;
  const sizes = [];

  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || labels[start] !== -1) continue;
    let head = 0;
    let tail = 0;
    queue[tail] = start;
    tail += 1;
    labels[start] = label;
    let size = 0;
    while (head < tail) {
      const index = queue[head];
      head += 1;
      size += 1;
      const x = index % width;
      const y = (index - x) / width;
      const neighbours = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, y > 0 ? index - width : -1, y < height - 1 ? index + width : -1];
      for (const neighbour of neighbours) {
        if (neighbour < 0 || !mask[neighbour] || labels[neighbour] !== -1) continue;
        labels[neighbour] = label;
        queue[tail] = neighbour;
        tail += 1;
      }
    }
    sizes.push(size);
    if (size > bestSize) {
      bestSize = size;
      best = label;
    }
    label += 1;
  }

  if (best === -1) return;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] && labels[i] !== best) mask[i] = 0;
  }
}

function smoothMask(mask, width, height, radius) {
  const copy = mask.slice();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let count = 0;
      let inside = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -radius; dx <= radius; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          count += 1;
          if (copy[yy * width + xx]) inside += 1;
        }
      }
      mask[y * width + x] = inside * 2 >= count ? 1 : 0;
    }
  }
}

/* -------------------------------------------------------------- heightfield */

/** Two-pass chamfer distance from the mask edge, in pixels. */
export function distanceTransform(mask, width, height) {
  const size = width * height;
  const distance = new Float32Array(size);
  const big = 1e9;
  for (let i = 0; i < size; i += 1) distance[i] = mask[i] ? big : 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (distance[i] === 0) continue;
      let best = distance[i];
      if (x > 0) best = Math.min(best, distance[i - 1] + 3);
      if (y > 0) {
        best = Math.min(best, distance[i - width] + 3);
        if (x > 0) best = Math.min(best, distance[i - width - 1] + 4);
        if (x < width - 1) best = Math.min(best, distance[i - width + 1] + 4);
      }
      distance[i] = best;
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const i = y * width + x;
      if (distance[i] === 0) continue;
      let best = distance[i];
      if (x < width - 1) best = Math.min(best, distance[i + 1] + 3);
      if (y < height - 1) {
        best = Math.min(best, distance[i + width] + 3);
        if (x < width - 1) best = Math.min(best, distance[i + width + 1] + 4);
        if (x > 0) best = Math.min(best, distance[i + width - 1] + 4);
      }
      distance[i] = best;
    }
  }
  for (let i = 0; i < size; i += 1) distance[i] /= 3;
  return distance;
}

export function smoothStep(edge0, edge1, value) {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
}

export function boxBlur(values, width, height, radius) {
  const out = new Float32Array(values.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -radius; dx <= radius; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          sum += values[yy * width + xx];
          count += 1;
        }
      }
      out[y * width + x] = sum / count;
    }
  }
  return out;
}

/**
 * Height in pixel units: the silhouette distance gives the body of the shape,
 * the high-pass of the luminance adds the surface detail the photo shows.
 */
export function buildHeightField({ mask, lum, width, height, bbox, options = {} }) {
  const distance = distanceTransform(mask, width, height);
  let maxDistance = 0;
  for (let i = 0; i < distance.length; i += 1) if (distance[i] > maxDistance) maxDistance = distance[i];

  const depth = (options.depth === undefined ? 0.55 : options.depth) * Math.min(bbox.width, bbox.height);
  const detail = options.detail === undefined ? 0.35 : options.detail;
  const profile = options.profile === undefined ? 0.62 : options.profile;
  const blurred = lum ? boxBlur(lum, width, height, 4) : null;
  const heights = new Float32Array(width * height);

  for (let i = 0; i < heights.length; i += 1) {
    if (!mask[i]) continue;
    const normalized = maxDistance > 0 ? distance[i] / maxDistance : 0;
    // A rounded shoulder at the silhouette keeps the rim from becoming a
    // one pixel cliff, which is what makes a reconstruction look torn.
    const shoulder = smoothStep(0, 0.32, normalized);
    const body = Math.pow(normalized, profile) * shoulder;
    let bump = 1;
    if (blurred) {
      const highPass = lum[i] - blurred[i];
      bump = 1 + detail * highPass * 3;
      if (bump < 0.72) bump = 0.72;
      if (bump > 1.35) bump = 1.35;
    }
    heights[i] = Math.max(0, depth * body * bump);
  }
  if (options.smooth !== false) {
    const smoothed = boxBlur(heights, width, height, 2);
    for (let i = 0; i < heights.length; i += 1) heights[i] = mask[i] ? smoothed[i] : 0;
  }
  return heights;
}

/* ------------------------------------------------------------------- mesh */

/**
 * Build a closed shell: a front surface, a mirrored back surface and a wall
 * along the silhouette. Vertices sit on the pixel corners so the wall can share
 * them with the surfaces.
 */
export function buildMesh({ mask, heights, image, width, height, bbox, options = {} }) {
  const crop = options.crop || null;
  const backRatio = options.backRatio === undefined ? 0.45 : options.backRatio;
  const backLimit = options.backLimit === undefined ? Infinity : options.backLimit;
  const unit = options.unit === undefined ? 1 : options.unit;
  const solid = options.solidColour || null;
  const brightness = options.brightness === undefined ? 1 : options.brightness;

  const inside = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    if (crop && (x < crop.x0 || x > crop.x1 || y < crop.y0 || y > crop.y1)) return false;
    return mask[y * width + x] === 1;
  };

  const centreX = (bbox.x0 + bbox.x1 + 1) / 2;
  const centreY = (bbox.y0 + bbox.y1 + 1) / 2;
  const thickness = Math.max(1.2, 0.018 * Math.max(bbox.width, bbox.height));

  const cornerCount = (width + 1) * (height + 1);
  const cornerInside = new Uint8Array(cornerCount);
  const heightSum = new Float32Array(cornerCount);
  const heightCount = new Uint8Array(cornerCount);
  const colourSum = new Float32Array(cornerCount * 3);
  const data = image ? image.data : null;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!inside(x, y)) continue;
      const h = heights[y * width + x];
      const p = (y * width + x) * 4;
      const r = solid ? solid[0] : data[p];
      const g = solid ? solid[1] : data[p + 1];
      const b = solid ? solid[2] : data[p + 2];
      for (let dy = 0; dy <= 1; dy += 1) {
        for (let dx = 0; dx <= 1; dx += 1) {
          const corner = (y + dy) * (width + 1) + (x + dx);
          cornerInside[corner] = 1;
          heightSum[corner] += h;
          heightCount[corner] += 1;
          colourSum[corner * 3] += r;
          colourSum[corner * 3 + 1] += g;
          colourSum[corner * 3 + 2] += b;
        }
      }
    }
  }

  const cornerVertex = new Int32Array(cornerCount).fill(-1);
  const positions = [];
  const colors = [];
  let vertexCount = 0;

  for (let y = 0; y <= height; y += 1) {
    for (let x = 0; x <= width; x += 1) {
      const corner = y * (width + 1) + x;
      if (!cornerInside[corner]) continue;
      const count = heightCount[corner] || 1;
      const h = heightSum[corner] / count;
      const r = colourSum[corner * 3] / count / 255;
      const g = colourSum[corner * 3 + 1] / count / 255;
      const b = colourSum[corner * 3 + 2] / count / 255;
      const px = (x - centreX) * unit;
      const py = -(y - centreY) * unit;
      // Thin the shell towards the silhouette so the rim is an edge, not a
      // wall of stair steps.
      const taper = 0.32 + 0.68 * Math.min(1, count / 4);
      const halfThickness = (thickness / 2) * taper;
      const front = h + halfThickness;
      const back = -(Math.min(h * backRatio, backLimit)) - halfThickness;

      cornerVertex[corner] = vertexCount;
      positions.push(px, py, front);
      colors.push(Math.min(1, r * brightness), Math.min(1, g * brightness), Math.min(1, b * brightness));
      positions.push(px, py, back);
      colors.push(Math.min(1, r * brightness), Math.min(1, g * brightness), Math.min(1, b * brightness));
      vertexCount += 2;
    }
  }

  const indices = [];
  let surfaceIndexEnd = 0;
  const front = (corner) => cornerVertex[corner];
  const back = (corner) => cornerVertex[corner] + 1;

  let boundaryEdges = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!inside(x, y)) continue;
      const a = y * (width + 1) + x;
      const b = a + 1;
      const c = a + (width + 1) + 1;
      const d = a + (width + 1);

      indices.push(front(a), front(d), front(c));
      indices.push(front(a), front(c), front(b));
      indices.push(back(a), back(c), back(d));
      indices.push(back(a), back(b), back(c));

      surfaceIndexEnd = indices.length;

      const walls = [];
      if (!inside(x, y - 1)) walls.push([a, b]);
      if (!inside(x + 1, y)) walls.push([b, c]);
      if (!inside(x, y + 1)) walls.push([c, d]);
      if (!inside(x - 1, y)) walls.push([d, a]);
      for (const [one, two] of walls) {
        boundaryEdges += 1;
        indices.push(front(one), front(two), back(two));
        indices.push(front(one), back(two), back(one));
      }
    }
  }

  const positionArray = new Float32Array(positions);
  const indexArray = new Uint32Array(indices);

  if (signedVolume(positionArray, indexArray) < 0) {
    for (let i = 0; i < indexArray.length; i += 3) {
      const swap = indexArray[i + 1];
      indexArray[i + 1] = indexArray[i + 2];
      indexArray[i + 2] = swap;
    }
  }

  const normals = computeNormals(positionArray, indexArray, surfaceIndexEnd);
  return {
    positions: positionArray,
    normals,
    colors: new Float32Array(colors),
    indices: indexArray,
    stats: {
      vertices: vertexCount,
      triangles: indexArray.length / 3,
      boundaryEdges,
      size: {
        x: (bbox.x1 - bbox.x0 + 1) * unit,
        y: (bbox.y1 - bbox.y0 + 1) * unit,
        z: thickness + Math.max(...Array.from(heights)) * (1 + backRatio)
      }
    }
  };
}

function signedVolume(positions, indices) {
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const cx = positions[c], cy = positions[c + 1], cz = positions[c + 2];
    volume += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return volume / 6;
}

export function computeNormals(positions, indices, limit = indices.length) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < Math.min(limit, indices.length); i += 3) {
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

export function meshStats(mesh) {
  const positions = mesh.positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[i + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }

  const edges = new Map();
  const indices = mesh.indices;
  const stride = 2097152;
  let open = 0;
  let nonManifold = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    for (let edge = 0; edge < 3; edge += 1) {
      const one = edge === 0 ? a : edge === 1 ? b : c;
      const two = edge === 0 ? b : edge === 1 ? c : a;
      const key = one < two ? one * stride + two : two * stride + one;
      const count = (edges.get(key) || 0) + 1;
      edges.set(key, count);
    }
  }
  for (const count of edges.values()) {
    if (count === 1) open += 1;
    else if (count > 2) nonManifold += 1;
  }

  return {
    vertices: mesh.positions.length / 3,
    triangles: indices.length / 3,
    boundaryEdges: mesh.stats ? mesh.stats.boundaryEdges : 0,
    watertight: open === 0 && nonManifold === 0,
    openEdges: open,
    nonManifoldEdges: nonManifold,
    min: { x: min[0], y: min[1], z: min[2] },
    max: { x: max[0], y: max[1], z: max[2] },
    size: { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] }
  };
}

/** Rotate, scale and move a mesh, returning new arrays. */
export function transformMesh(mesh, { rotate = [0, 0, 0], scale = 1, translate = [0, 0, 0] } = {}) {
  const [rx, ry, rz] = rotate;
  const cosX = Math.cos(rx), sinX = Math.sin(rx);
  const cosY = Math.cos(ry), sinY = Math.sin(ry);
  const cosZ = Math.cos(rz), sinZ = Math.sin(rz);
  const positions = new Float32Array(mesh.positions.length);
  const normals = mesh.normals ? new Float32Array(mesh.normals.length) : null;

  const rotateVector = (x, y, z) => {
    let nx = x * cosY + z * sinY;
    let nz = -x * sinY + z * cosY;
    let ny = y * cosX - nz * sinX;
    nz = y * sinX + nz * cosX;
    const fx = nx * cosZ - ny * sinZ;
    const fy = nx * sinZ + ny * cosZ;
    return [fx, fy, nz];
  };

  for (let i = 0; i < mesh.positions.length; i += 3) {
    const [x, y, z] = rotateVector(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]);
    positions[i] = x * scale + translate[0];
    positions[i + 1] = y * scale + translate[1];
    positions[i + 2] = z * scale + translate[2];
    if (normals) {
      const [nx, ny, nz] = rotateVector(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
      normals[i] = nx;
      normals[i + 1] = ny;
      normals[i + 2] = nz;
    }
  }

  return {
    positions,
    normals: normals || computeNormals(positions, mesh.indices),
    colors: mesh.colors,
    indices: mesh.indices,
    stats: mesh.stats
  };
}

/** Scale a mesh so its longest side is the requested number of millimetres. */
export function scaleToSize(mesh, millimetres) {
  const stats = meshStats(mesh);
  const longest = Math.max(stats.size.x, stats.size.y, stats.size.z) || 1;
  const factor = millimetres / longest;
  return { factor, mesh: transformMesh(mesh, { scale: factor }) };
}

/** Turn the four trim sliders into a pixel crop rectangle. */
export function cropFromTrim(bbox, trim = {}) {
  const left = trim.left || 0;
  const right = trim.right || 0;
  const top = trim.top || 0;
  const bottom = trim.bottom || 0;
  if (!left && !right && !top && !bottom) return null;
  const x0 = Math.max(bbox.x0, Math.round(bbox.x0 + left * bbox.width));
  const x1 = Math.min(bbox.x1, Math.round(bbox.x1 - right * bbox.width));
  const y0 = Math.max(bbox.y0, Math.round(bbox.y0 + top * bbox.height));
  const y1 = Math.min(bbox.y1, Math.round(bbox.y1 - bottom * bbox.height));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}


/**
 * Turn a model alpha matte into a clean mask: threshold, keep the largest blob,
 * fill the holes, smooth once.
 */
export function maskFromAlpha(alpha, width, height, options = {}) {
  const threshold = options.threshold === undefined ? 0.5 : options.threshold;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = alpha[i] >= threshold ? 1 : 0;
  keepLargestComponent(mask, width, height);
  fillHoles(mask, width, height);
  if (options.smooth !== false) smoothMask(mask, width, height, 1);
  return mask;
}

function fillHoles(mask, width, height) {
  const total = width * height;
  const reachable = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const seed = (index) => {
    if (reachable[index] || mask[index]) return;
    reachable[index] = 1;
    queue[tail] = index;
    tail += 1;
  };
  for (let x = 0; x < width; x += 1) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    seed(y * width);
    seed(y * width + width - 1);
  }
  while (head < tail) {
    const index = queue[head];
    head += 1;
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) seed(index - 1);
    if (x < width - 1) seed(index + 1);
    if (y > 0) seed(index - width);
    if (y < height - 1) seed(index + width);
  }
  for (let i = 0; i < total; i += 1) {
    if (!mask[i] && !reachable[i]) mask[i] = 1;
  }
}

/**
 * Height field from a real depth map: the model's relative depth, stretched
 * across the subject, tapered to zero at the silhouette so the rim closes.
 */
export function heightFieldFromDepth({ mask, depth, width, height, bbox, options = {} }) {
  const values = [];
  for (let i = 0; i < depth.length; i += 1) {
    if (mask[i]) values.push(depth[i]);
  }
  if (values.length === 0) return new Float32Array(width * height);
  values.sort((a, b) => a - b);
  const low = values[Math.floor(values.length * 0.02)];
  const high = values[Math.floor(values.length * 0.98)];
  const range = high - low || 1;

  const distance = distanceTransform(mask, width, height);
  let maxDistance = 0;
  for (let i = 0; i < distance.length; i += 1) if (distance[i] > maxDistance) maxDistance = distance[i];

  const depthScale = (options.depth === undefined ? 0.55 : options.depth) * Math.min(bbox.width, bbox.height);
  const detail = options.detail === undefined ? 0.35 : options.detail;
  const heights = new Float32Array(width * height);

  for (let i = 0; i < heights.length; i += 1) {
    if (!mask[i]) continue;
    const normalized = maxDistance > 0 ? distance[i] / maxDistance : 0;
    const shoulder = smoothStep(0, 0.22, normalized);
    const raw = (depth[i] - low) / range;
    const shaped = Math.pow(Math.max(0, Math.min(1, raw)), 1.0);
    // The model depth sets the shape; the photo's shading adds fine relief.
    heights[i] = Math.max(0, depthScale * (0.25 + 0.75 * shaped) * shoulder * (1 + detail * 0.15));
  }
  const smoothed = boxBlur(heights, width, height, 1);
  for (let i = 0; i < heights.length; i += 1) heights[i] = mask[i] ? smoothed[i] : 0;
  return heights;
}

/** Full pipeline when the models are available: mask and depth in, mesh out. */
export function reconstructFromMaps({ image, alpha, depth, options = {} }) {
  const width = image.width;
  const height = image.height;
  const mask = maskFromAlpha(alpha, width, height, { threshold: options.alphaThreshold, smooth: options.smoothMask });

  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  let coverage = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      coverage += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return { image, mask, maskInfo: { mask, width, height, bbox: null, coverage: 0 }, heights: null, mesh: null, stats: null };

  const bbox = { x0, y0, x1, y1, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  const heights = heightFieldFromDepth({ mask, depth, width, height, bbox, options });

  const cutFront = options.cutFront === undefined ? 1 : options.cutFront;
  if (cutFront < 1) {
    let maxHeight = 0;
    for (let i = 0; i < heights.length; i += 1) if (heights[i] > maxHeight) maxHeight = heights[i];
    const limit = maxHeight * cutFront;
    for (let i = 0; i < heights.length; i += 1) if (heights[i] > limit) heights[i] = limit;
  }

  const backRatio = options.backRatio === undefined ? 0.45 : options.backRatio;
  const cutBack = options.cutBack === undefined ? 1 : options.cutBack;
  const crop = options.crop || cropFromTrim(bbox, options.trim);
  const mesh = buildMesh({
    mask,
    heights,
    image,
    width,
    height,
    bbox,
    options: { ...options, crop, backLimit: 1e9 * cutBack }
  });
  const maskInfo = { mask, width, height, bbox, coverage: coverage / (width * height) };
  return { image, mask, maskInfo, heights, mesh, stats: meshStats(mesh) };
}

/** The whole pipeline: photo in, mesh and statistics out. */
export function reconstruct(source, options = {}) {
  const image = resizeImage(source, options.maxSize || 220);
  const maskInfo = segment(image, options);
  if (!maskInfo.bbox) {
    return { image, mask: maskInfo.mask, maskInfo, heights: null, mesh: null, stats: null };
  }
  const lum = luminance(image);
  const heights = buildHeightField({
    mask: maskInfo.mask,
    lum,
    width: image.width,
    height: image.height,
    bbox: maskInfo.bbox,
    options
  });

  let maxHeight = 0;
  for (let i = 0; i < heights.length; i += 1) if (heights[i] > maxHeight) maxHeight = heights[i];

  const cutFront = options.cutFront === undefined ? 1 : options.cutFront;
  if (cutFront < 1) {
    const limit = maxHeight * cutFront;
    for (let i = 0; i < heights.length; i += 1) if (heights[i] > limit) heights[i] = limit;
  }

  const backRatio = options.backRatio === undefined ? 0.45 : options.backRatio;
  const cutBack = options.cutBack === undefined ? 1 : options.cutBack;
  const crop = options.crop || cropFromTrim(maskInfo.bbox, options.trim);

  const mesh = buildMesh({
    mask: maskInfo.mask,
    heights,
    image,
    width: image.width,
    height: image.height,
    bbox: maskInfo.bbox,
    options: { ...options, crop, backLimit: maxHeight * backRatio * cutBack }
  });
  return { image, mask: maskInfo.mask, maskInfo, heights, mesh, stats: meshStats(mesh), maxHeight, crop };
}
