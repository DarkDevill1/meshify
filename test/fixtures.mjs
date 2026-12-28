/**
 * Synthetic photos for the tests and the samples. Everything is drawn pixel by
 * pixel so the fixtures are deterministic and no image library is needed.
 */

export function makeImage(width, height, background = [250, 250, 250]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = background[0];
    data[i * 4 + 1] = background[1];
    data[i * 4 + 2] = background[2];
    data[i * 4 + 3] = 255;
  }
  return { width, height, data };
}

export function setPixel(image, x, y, colour, alpha = 255) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const p = (y * image.width + x) * 4;
  image.data[p] = colour[0];
  image.data[p + 1] = colour[1];
  image.data[p + 2] = colour[2];
  image.data[p + 3] = alpha;
}

export function fillCircle(image, cx, cy, radius, colour) {
  for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y += 1) {
    for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) setPixel(image, x, y, colour);
    }
  }
}

export function fillRect(image, x0, y0, x1, y1, colour) {
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) setPixel(image, x, y, colour);
  }
}

export function makeCircleImage(size = 64, radius = 20, colour = [214, 74, 58]) {
  const image = makeImage(size, size);
  fillCircle(image, size / 2 - 0.5, size / 2 - 0.5, radius, colour);
  return image;
}

export function makeSquareImage(size = 64, margin = 16, colour = [58, 132, 214]) {
  const image = makeImage(size, size);
  fillRect(image, margin, margin, size - margin - 1, size - margin - 1, colour);
  return image;
}

export function makeRingImage(size = 72, outer = 26, inner = 12, colour = [40, 160, 120]) {
  const image = makeImage(size, size);
  fillCircle(image, size / 2 - 0.5, size / 2 - 0.5, outer, colour);
  fillCircle(image, size / 2 - 0.5, size / 2 - 0.5, inner, [250, 250, 250]);
  return image;
}

export function makeTwoBlobs(size = 80) {
  const image = makeImage(size, size);
  fillCircle(image, 26, 40, 18, [200, 60, 60]);
  fillCircle(image, 66, 14, 5, [60, 60, 200]);
  return image;
}

/** A toy on a plain background: a head, a body, two arms and two legs. */
export function makeToyImage(size = 180) {
  const image = makeImage(size, size, [242, 240, 236]);
  const scale = size / 180;
  const s = (value) => Math.round(value * scale);
  fillRect(image, s(74), s(96), s(106), s(140), [64, 116, 196]);
  fillCircle(image, s(90), s(70), s(26), [232, 176, 96]);
  fillRect(image, s(48), s(100), s(70), s(112), [64, 116, 196]);
  fillRect(image, s(110), s(100), s(132), s(112), [64, 116, 196]);
  fillRect(image, s(74), s(142), s(86), s(164), [214, 88, 70]);
  fillRect(image, s(94), s(142), s(106), s(164), [214, 88, 70]);
  fillCircle(image, s(81), s(64), s(4), [40, 40, 46]);
  fillCircle(image, s(99), s(64), s(4), [40, 40, 46]);
  for (let x = s(72); x < s(108); x += 1) {
    const t = (x - s(72)) / Math.max(1, s(108) - s(72));
    const shade = Math.round(210 + 30 * Math.cos(t * Math.PI));
    setPixel(image, x, s(78), [shade, shade - 40, shade - 60]);
  }
  return image;
}

/** A mug-like shape with a handle hole, useful for the hole filling test. */
export function makeMugImage(size = 140) {
  const image = makeImage(size, size, [238, 238, 238]);
  fillRect(image, 30, 34, 92, 112, [180, 70, 60]);
  fillCircle(image, 92, 70, 22, [180, 70, 60]);
  fillCircle(image, 92, 70, 12, [238, 238, 238]);
  return image;
}

/**
 * A red disc on a white background with a one pixel rim that is a 50/50 mix of
 * the two, which is what a real photo does where the subject meets the
 * background. Used to check that the background is taken back out of the rim.
 */
export function makeMixedRimImage(size = 64, radius = 20) {
  const image = makeImage(size, size, [250, 250, 250]);
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  const subject = [214, 74, 58];
  const background = [250, 250, 250];
  const alpha = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      let a = 0;
      if (d <= radius - 1) a = 1;
      else if (d <= radius) a = 0.5;
      alpha[y * size + x] = a;
      const p = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        image.data[p + channel] = Math.round(a * subject[channel] + (1 - a) * background[channel]);
      }
    }
  }
  return { image, alpha, radius };
}

/** A matte with speckle in the background and a small island next to the disc. */
export function makeSpeckledMatte(size = 64, radius = 18) {
  const alpha = new Float32Array(size * size);
  const cx = size / 2 - 0.5;
  const cy = size / 2 - 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      alpha[y * size + x] = Math.hypot(x - cx, y - cy) <= radius ? 1 : 0;
    }
  }
  // Speckle: single pixels scattered over the background.
  for (let i = 0; i < 40; i += 1) {
    const x = (i * 17 + 5) % size;
    const y = (i * 29 + 11) % size;
    if (Math.hypot(x - cx, y - cy) > radius + 3) alpha[y * size + x] = 1;
  }
  // An island, small enough to be debris.
  for (let y = 2; y <= 4; y += 1) {
    for (let x = 2; x <= 4; x += 1) alpha[y * size + x] = 1;
  }
  return alpha;
}
