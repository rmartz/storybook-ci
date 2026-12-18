import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';

import { CROP_MARGIN, cropToContent } from '../src/crop.js';

const WHITE = 0xff;
const WIDTH = 200;
const HEIGHT = 100;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A render: plain background with one black rectangle, if given. */
function render(rect?: Rect, size = { width: WIDTH, height: HEIGHT }, background = WHITE): Buffer {
  const png = new PNG(size);
  for (let y = 0; y < size.height; y += 1) {
    for (let x = 0; x < size.width; x += 1) {
      const inside =
        rect && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      const at = (y * size.width + x) * 4;
      png.data.fill(inside ? 0 : background, at, at + 3);
      png.data[at + 3] = 0xff;
    }
  }
  return PNG.sync.write(png);
}

const sizeOf = (image?: Buffer) => {
  const { width, height } = PNG.sync.read(image ?? Buffer.alloc(0));
  return { width, height };
};

const isBlack = (image: Buffer | undefined, x: number, y: number) => {
  const png = PNG.sync.read(image ?? Buffer.alloc(0));
  return png.data[(y * png.width + x) * 4] === 0;
};

describe('cropToContent', () => {
  it('crops to the content plus a margin', () => {
    const [cropped] = cropToContent([render({ x: 50, y: 40, width: 30, height: 10 })]);
    expect(sizeOf(cropped)).toEqual({ width: 30 + 2 * CROP_MARGIN, height: 10 + 2 * CROP_MARGIN });
    expect(isBlack(cropped, CROP_MARGIN, CROP_MARGIN)).toBe(true);
    expect(isBlack(cropped, CROP_MARGIN - 1, CROP_MARGIN)).toBe(false);
  });

  it('keeps the margin inside the image', () => {
    const [cropped] = cropToContent([render({ x: 0, y: 5, width: 30, height: 10 })]);
    expect(sizeOf(cropped)).toEqual({ width: 30 + CROP_MARGIN, height: 15 + CROP_MARGIN });
  });

  it('crops a pair alike, so a component that moved still shows it', () => {
    const [before, after] = cropToContent([
      render({ x: 40, y: 40, width: 10, height: 10 }),
      render({ x: 60, y: 40, width: 10, height: 10 }),
    ]);
    expect(sizeOf(before)).toEqual(sizeOf(after));
    expect(isBlack(before, CROP_MARGIN, CROP_MARGIN)).toBe(true);
    expect(isBlack(after, CROP_MARGIN, CROP_MARGIN)).toBe(false);
    expect(isBlack(after, CROP_MARGIN + 20, CROP_MARGIN)).toBe(true);
  });

  it('finds the content of each side against its own background', () => {
    const rect = { x: 50, y: 40, width: 30, height: 10 };
    const [light, dark] = cropToContent([render(rect), render(rect, undefined, 0x22)]);
    expect(sizeOf(light)).toEqual({ width: 62, height: 42 });
    expect(sizeOf(dark)).toEqual({ width: 62, height: 42 });
  });

  it.each([
    ['footer', { x: 0, y: 70, width: WIDTH, height: 30 }, { width: 200, height: 46 }],
    ['side panel', { x: 150, y: 0, width: 50, height: HEIGHT }, { width: 66, height: 100 }],
  ])('keeps a plain %s that covers a corner', (_name, rect, size) => {
    const [cropped] = cropToContent([render(rect)]);
    expect(sizeOf(cropped)).toEqual(size);
  });

  it('crops a pair with one blank side to the other', () => {
    const [blank] = cropToContent([render(), render({ x: 50, y: 40, width: 30, height: 10 })]);
    expect(sizeOf(blank)).toEqual({ width: 62, height: 42 });
  });

  it.each([
    ['blank renders', [render(), render()]],
    ['a story that fills the viewport', [render({ x: 2, y: 2, width: 196, height: 96 })]],
    [
      'renders of different sizes',
      [render({ x: 50, y: 40, width: 5, height: 5 }), render(undefined, { width: 90, height: 90 })],
    ],
    ['no images', []],
  ])('leaves %s alone', (_case, images) => {
    expect(cropToContent(images)).toEqual(images);
  });
});
