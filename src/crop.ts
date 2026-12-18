import { PNG } from 'pngjs';

/** Pixels of background kept around the content. */
export const CROP_MARGIN = 16;

/** Pixel bounds; `right` and `bottom` are exclusive. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Crop the renders of one story to what they show, so a small component is not lost in
 * a viewport of empty background. Every image gets the same crop, around the content of
 * all of them: the Before and After stay aligned and at one scale, and a component that
 * only moved still visibly moves.
 *
 * Images are returned as they are when any of them has no clear background, or when
 * their sizes differ and they cannot share a crop.
 */
export function cropToContent(images: Buffer[]): Buffer[] {
  const decoded = images.map((image) => PNG.sync.read(image));
  const [first] = decoded;
  if (!first) return images;
  const { width, height } = first;
  if (decoded.some((png) => png.width !== width || png.height !== height)) return images;

  const boxes: Box[] = [];
  for (const png of decoded) {
    const background = backgroundOf(png);
    if (background === null) return images;
    const box = contentBox(png, background);
    if (box) boxes.push(box);
  }
  if (boxes.length === 0) return images;
  const left = Math.max(0, Math.min(...boxes.map((box) => box.left)) - CROP_MARGIN);
  const top = Math.max(0, Math.min(...boxes.map((box) => box.top)) - CROP_MARGIN);
  const right = Math.min(width, Math.max(...boxes.map((box) => box.right)) + CROP_MARGIN);
  const bottom = Math.min(height, Math.max(...boxes.map((box) => box.bottom)) + CROP_MARGIN);
  if (right - left === width && bottom - top === height) return images;

  return decoded.map((png) => {
    const cropped = new PNG({ width: right - left, height: bottom - top });
    PNG.bitblt(png, cropped, left, top, cropped.width, cropped.height, 0, 0);
    // pngjs's default strategy can make a crop full of text larger than the original.
    return PNG.sync.write(cropped, { deflateStrategy: 0 });
  });
}

/** The smallest box holding every pixel that is not `background`; `null` if all are. */
function contentBox({ width, height, data }: PNG, background: number): Box | null {
  const box: Box = { left: width, top: height, right: 0, bottom: 0 };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data.readUInt32LE((y * width + x) * 4) === background) continue;
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x + 1);
      box.top = Math.min(box.top, y);
      box.bottom = y + 1;
    }
  }
  return box.right === 0 ? null : box;
}

/**
 * The color of the right and bottom edges if they are one plain color, else `null`.
 * Content usually starts at the top left, so those edges are the likeliest to show the
 * empty page. A header, footer or side panel breaks at least one of them, and then a
 * flat component and the page look alike: guessing wrong would trim the component away,
 * so there is no answer.
 */
function backgroundOf({ width, height, data }: PNG): number | null {
  const colorAt = (x: number, y: number) => data.readUInt32LE((y * width + x) * 4);
  const background = colorAt(width - 1, height - 1);
  for (let x = 0; x < width; x += 1) if (colorAt(x, height - 1) !== background) return null;
  for (let y = 0; y < height; y += 1) if (colorAt(width - 1, y) !== background) return null;
  return background;
}
