import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const publicDir = path.join(__dirname, '../public');

type Rgb = { red: number; green: number; blue: number };

type SvgShape = {
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
  fill: Rgb;
};

type ManifestIcon = { src: string; sizes: string; type: string };

type Manifest = { background_color?: unknown; icons: ManifestIcon[] };

type DecodedPng = { width: number; height: number; pixels: Uint8Array };

const SUBSAMPLES_PER_AXIS = 8;
const MAX_CHANNEL_DIFFERENCE = 96;
const MAX_MISMATCHED_PIXEL_RATIO = 0.01;

const namedColours: Record<string, Rgb> = {
  white: { red: 255, green: 255, blue: 255 },
};

const parseColour = (value: string | undefined): Rgb => {
  if (value === undefined) {
    throw new Error('SVG shape has no fill attribute');
  }
  const hex = /^#([0-9a-fA-F]{6})$/.exec(value);
  if (hex) {
    const digits = hex[1];
    return {
      red: Number.parseInt(digits.slice(0, 2), 16),
      green: Number.parseInt(digits.slice(2, 4), 16),
      blue: Number.parseInt(digits.slice(4, 6), 16),
    };
  }
  const named = namedColours[value];
  if (named === undefined) {
    throw new Error(`Unsupported SVG fill colour: ${value}`);
  }
  return named;
};

const toHex = (colour: Rgb): string =>
  `#${[colour.red, colour.green, colour.blue]
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`;

const parseSvg = (svg: string): { viewBoxSize: number; shapes: SvgShape[] } => {
  const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!viewBox) {
    throw new Error('SVG has no viewBox');
  }
  const shapes = [...svg.matchAll(/<rect\s+([^>]*?)\/>/g)].map((match) => {
    const attributes = Object.fromEntries(
      [...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((pair) => [
        pair[1],
        pair[2],
      ]),
    );
    return {
      x: Number(attributes.x ?? 0),
      y: Number(attributes.y ?? 0),
      width: Number(attributes.width),
      height: Number(attributes.height),
      rx: Number(attributes.rx ?? 0),
      fill: parseColour(attributes.fill),
    };
  });
  return { viewBoxSize: Number(viewBox[1]), shapes };
};

const isInsideRoundedShape = (
  shape: SvgShape,
  pointX: number,
  pointY: number,
): boolean => {
  const right = shape.x + shape.width;
  const bottom = shape.y + shape.height;
  if (
    pointX < shape.x ||
    pointX > right ||
    pointY < shape.y ||
    pointY > bottom
  ) {
    return false;
  }
  if (shape.rx === 0) {
    return true;
  }
  const centreX = Math.min(
    Math.max(pointX, shape.x + shape.rx),
    right - shape.rx,
  );
  const centreY = Math.min(
    Math.max(pointY, shape.y + shape.rx),
    bottom - shape.rx,
  );
  return (
    (pointX - centreX) ** 2 + (pointY - centreY) ** 2 <= shape.rx * shape.rx
  );
};

const rasteriseSvgPixel = (
  shapes: SvgShape[],
  viewBoxSize: number,
  size: number,
  pixelX: number,
  pixelY: number,
): { alpha: number; red: number; green: number; blue: number } => {
  const scale = viewBoxSize / size;
  let covered = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let sampleY = 0; sampleY < SUBSAMPLES_PER_AXIS; sampleY++) {
    for (let sampleX = 0; sampleX < SUBSAMPLES_PER_AXIS; sampleX++) {
      const pointX = (pixelX + (sampleX + 0.5) / SUBSAMPLES_PER_AXIS) * scale;
      const pointY = (pixelY + (sampleY + 0.5) / SUBSAMPLES_PER_AXIS) * scale;
      let colour: Rgb | null = null;
      for (const shape of shapes) {
        if (isInsideRoundedShape(shape, pointX, pointY)) {
          colour = shape.fill;
        }
      }
      if (colour !== null) {
        covered++;
        red += colour.red;
        green += colour.green;
        blue += colour.blue;
      }
    }
  }
  const samples = SUBSAMPLES_PER_AXIS * SUBSAMPLES_PER_AXIS;
  if (covered === 0) {
    return { alpha: 0, red: 0, green: 0, blue: 0 };
  }
  return {
    alpha: covered / samples,
    red: red / covered,
    green: green / covered,
    blue: blue / covered,
  };
};

const decodePng = (buffer: Buffer): DecodedPng => {
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = -1;
  const dataChunks: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colourType = data[9];
    }
    if (type === 'IDAT') {
      dataChunks.push(data);
    }
    offset += 12 + length;
  }
  if (colourType !== 6 || (bitDepth !== 8 && bitDepth !== 16)) {
    throw new Error(
      `Unsupported PNG format: colour type ${colourType}, bit depth ${bitDepth}`,
    );
  }
  const bytesPerSample = bitDepth / 8;
  const bytesPerPixel = 4 * bytesPerSample;
  const stride = width * bytesPerPixel;
  const raw = zlib.inflateSync(Buffer.concat(dataChunks));
  const unfiltered = Buffer.alloc(height * stride);
  let previousRow = Buffer.alloc(stride);
  for (let row = 0; row < height; row++) {
    const filterType = raw[row * (stride + 1)];
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const current = Buffer.alloc(stride);
    for (let column = 0; column < stride; column++) {
      const left =
        column >= bytesPerPixel ? current[column - bytesPerPixel] : 0;
      const up = previousRow[column];
      const upLeft =
        column >= bytesPerPixel ? previousRow[column - bytesPerPixel] : 0;
      let value = line[column];
      if (filterType === 1) {
        value += left;
      } else if (filterType === 2) {
        value += up;
      } else if (filterType === 3) {
        value += (left + up) >> 1;
      } else if (filterType === 4) {
        const estimate = left + up - upLeft;
        const distanceLeft = Math.abs(estimate - left);
        const distanceUp = Math.abs(estimate - up);
        const distanceUpLeft = Math.abs(estimate - upLeft);
        if (distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft) {
          value += left;
        } else if (distanceUp <= distanceUpLeft) {
          value += up;
        } else {
          value += upLeft;
        }
      }
      current[column] = value & 255;
    }
    current.copy(unfiltered, row * stride);
    previousRow = current;
  }
  const pixels = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height * 4; index++) {
    pixels[index] = unfiltered[index * bytesPerSample];
  }
  return { width, height, pixels };
};

const svgSource = fs.readFileSync(path.join(publicDir, 'favicon.svg'), 'utf-8');
const parsedSvg = parseSvg(svgSource);
const backgroundShape = parsedSvg.shapes[0];
const expectedBackgroundColour = toHex(backgroundShape.fill);

const manifest: Manifest = JSON.parse(
  fs.readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf-8'),
);

const sharpColourAt = (
  shapes: SvgShape[],
  viewBoxSize: number,
  size: number,
  pixelX: number,
  pixelY: number,
): Rgb | null => {
  const scale = viewBoxSize / size;
  const pointX = (pixelX + 0.5) * scale;
  const pointY = (pixelY + 0.5) * scale;
  let colour: Rgb | null = null;
  for (const shape of shapes) {
    if (isInsideRoundedShape(shape, pointX, pointY)) {
      colour = shape.fill;
    }
  }
  return colour;
};

const outerCornerSquareSize = (
  size: number,
  viewBoxSize: number,
  cornerRadius: number,
): number => (cornerRadius * size) / viewBoxSize;

const isInOuterCornerSquare = (
  pixelX: number,
  pixelY: number,
  size: number,
  cornerSquareSize: number,
): boolean =>
  (pixelX < cornerSquareSize || pixelX >= size - cornerSquareSize) &&
  (pixelY < cornerSquareSize || pixelY >= size - cornerSquareSize);

describe('PWA manifest background colour', () => {
  it('equals the navy fill of the favicon.svg background shape', () => {
    expect(manifest.background_color).toBe(expectedBackgroundColour);
  });
});

describe('PWA manifest icons', () => {
  test.each(manifest.icons)(
    'renders $src at the declared pixel size $sizes',
    (icon) => {
      const declaredSize = Number(icon.sizes.split('x')[0]);
      const png = decodePng(fs.readFileSync(path.join(publicDir, icon.src)));
      expect(png.width).toBe(declaredSize);
      expect(png.height).toBe(declaredSize);
    },
  );

  test.each(manifest.icons)(
    'matches favicon.svg exactly outside the outer rounded corners of $src at $sizes',
    (icon) => {
      const size = Number(icon.sizes.split('x')[0]);
      const png = decodePng(fs.readFileSync(path.join(publicDir, icon.src)));
      const cornerSquareSize = outerCornerSquareSize(
        size,
        parsedSvg.viewBoxSize,
        backgroundShape.rx,
      );
      const mismatches: string[] = [];
      let comparedPixels = 0;
      for (let pixelY = 0; pixelY < size; pixelY++) {
        for (let pixelX = 0; pixelX < size; pixelX++) {
          if (isInOuterCornerSquare(pixelX, pixelY, size, cornerSquareSize)) {
            continue;
          }
          comparedPixels++;
          const expected = sharpColourAt(
            parsedSvg.shapes,
            parsedSvg.viewBoxSize,
            size,
            pixelX,
            pixelY,
          );
          if (expected === null) {
            throw new Error(
              `favicon.svg has no opaque shape at pixel (${pixelX}, ${pixelY})`,
            );
          }
          const index = (pixelY * size + pixelX) * 4;
          const actual = [
            png.pixels[index],
            png.pixels[index + 1],
            png.pixels[index + 2],
            png.pixels[index + 3],
          ];
          const expectedRgba = [
            expected.red,
            expected.green,
            expected.blue,
            255,
          ];
          if (
            actual.some((value, channel) => value !== expectedRgba[channel])
          ) {
            mismatches.push(
              `(${pixelX},${pixelY}) actual ${actual.join(',')} expected ${expectedRgba.join(',')}`,
            );
          }
        }
      }
      expect(comparedPixels).toBe(
        size * size - 4 * cornerSquareSize * cornerSquareSize,
      );
      expect(mismatches.slice(0, 10)).toEqual([]);
      expect(mismatches.length).toBe(0);
    },
  );

  test.each(manifest.icons)(
    'matches favicon.svg within antialiasing tolerance inside the outer rounded corners of $src at $sizes',
    (icon) => {
      const size = Number(icon.sizes.split('x')[0]);
      const png = decodePng(fs.readFileSync(path.join(publicDir, icon.src)));
      const cornerSquareSize = outerCornerSquareSize(
        size,
        parsedSvg.viewBoxSize,
        backgroundShape.rx,
      );
      let cornerPixels = 0;
      let mismatchedPixels = 0;
      for (let pixelY = 0; pixelY < png.height; pixelY++) {
        for (let pixelX = 0; pixelX < png.width; pixelX++) {
          if (!isInOuterCornerSquare(pixelX, pixelY, size, cornerSquareSize)) {
            continue;
          }
          cornerPixels++;
          const expected = rasteriseSvgPixel(
            parsedSvg.shapes,
            parsedSvg.viewBoxSize,
            png.width,
            pixelX,
            pixelY,
          );
          const index = (pixelY * png.width + pixelX) * 4;
          const actualAlpha = png.pixels[index + 3] / 255;
          const premultipliedActual = [
            png.pixels[index] * actualAlpha,
            png.pixels[index + 1] * actualAlpha,
            png.pixels[index + 2] * actualAlpha,
            png.pixels[index + 3],
          ];
          const premultipliedExpected = [
            expected.red * expected.alpha,
            expected.green * expected.alpha,
            expected.blue * expected.alpha,
            expected.alpha * 255,
          ];
          const largestDifference = Math.max(
            ...premultipliedActual.map((value, channel) =>
              Math.abs(value - premultipliedExpected[channel]),
            ),
          );
          if (largestDifference > MAX_CHANNEL_DIFFERENCE) {
            mismatchedPixels++;
          }
        }
      }
      expect(cornerPixels).toBe(4 * cornerSquareSize * cornerSquareSize);
      expect(mismatchedPixels / cornerPixels).toBeLessThanOrEqual(
        MAX_MISMATCHED_PIXEL_RATIO,
      );
    },
  );
});
