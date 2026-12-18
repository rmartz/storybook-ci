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
 * Only the colour that dominates the image's edge is cut, so shadows, dialogs and overlays survive, and a
 * story that fills the viewport is returned as it is. So are images that cannot share a
 * crop because their sizes differ.
 */
export function cropToContent(images: Buffer[]): Buffer[] {
  const decoded = images.map((image) => PNG.sync.read(image));
  const [first] = decoded;
  if (!first) return images;
  const { width, height } = first;
  if (decoded.some((png) => png.width !== width || png.height !== height)) return images;

  const boxes = decoded.map(contentBox).filter((box) => box !== null);
  if (boxes.length === 0) return images;
  const left = Math.max(0, Math.min(...boxes.map((box) => box.left)) - CROP_MARGIN);
  const top = Math.max(0, Math.min(...boxes.map((box) => box.top)) - CROP_MARGIN);
  const right = Math.min(width, Math.max(...boxes.map((box) => box.right)) + CROP_MARGIN);
  const bottom = Math.min(height, Math.max(...boxes.map((box) => box.bottom)) + CROP_MARGIN);
  if (right - left === width && bottom - top === height) return images;

  return decoded.map((png) => {
    const cropped = new PNG({ width: right - left, height: bottom - top });
    PNG.bitblt(png, cropped, left, top, cropped.width, cropped.height, 0, 0);
    return PNG.sync.write(cropped);
  });
}

/** The smallest box holding every pixel that is not background; `null` if all are. */
function contentBox(png: PNG): Box | null {
  const { width, height, data } = png;
  const background = backgroundOf(png);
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
 * The most common colour along the image's edge. A single corner would not do: a plain
 * footer or side panel covering it would pass for background and be trimmed away.
 */
function backgroundOf({ width, height, data }: PNG): number | undefined {
  const counts = new Map<number, number>();
  const count = (x: number, y: number) => {
    const colour = data.readUInt32LE((y * width + x) * 4);
    counts.set(colour, (counts.get(colour) ?? 0) + 1);
  };
  for (let x = 0; x < width; x += 1) {
    count(x, 0);
    count(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    count(0, y);
    count(width - 1, y);
  }
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0];
}
