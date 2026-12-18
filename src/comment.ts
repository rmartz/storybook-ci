import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { cropToContent } from './crop.js';
import {
  buildGalleryBody,
  pairRenders,
  partitionUnchanged,
  rowAttachments,
  splitGallery,
} from './gallery.js';
import { errorMessage } from './lib/error-message.js';
import { writeRenders } from './renders.js';
import { hideStaleGalleries } from './stale-galleries.js';
import type { CapturedStory } from './capture.js';
import type { BaseRenderStatus, GalleryRow, RenderedStory } from './gallery.js';

export interface PostOptions {
  repo: string;
  prNumber: string;
  headSha: string;
  /** Directory the PNGs are written to; `gh` runs here so `--attach` paths are bare. */
  outputDir: string;
  /** HTML marker that tags every gallery comment, so earlier ones can be hidden. */
  marker: string;
  /**
   * Base-render entries to pair against, already written to `outputDir` by the
   * `capture-base` step. Empty unless `capture-base` is enabled.
   */
  before?: RenderedStory[];
  /** Whether a base render was asked for, and whether it survived. */
  baseStatus?: BaseRenderStatus;
  /** Did each render capture everything it selected? Drives the empty-cell label. */
  baseComplete?: boolean;
  headComplete?: boolean;
  /**
   * Optional one-line PAT-expiry warning from the preflight, rendered as a
   * footer. Empty in the ordinary case — a token with no expiration date, or one
   * expiring beyond the warning threshold.
   */
  expiryNote?: string;
}

/**
 * Write the captured PNGs to `outputDir`, then post a marker-tagged PR comment
 * whose images are GitHub **user-attachments**, uploaded by `gh pr comment
 * --attach`. `--attach` uploads each file and rewrites the local path referenced
 * in the body to a permanent `github.com/user-attachments/…` URL (gh ≥ 2.99),
 * which is what lets the shared action drop the old orphan-branch hosting
 * entirely. Each run posts a new comment and then hides the earlier
 * galleries as outdated (see stale-galleries.ts). It does not edit in place:
 * `--edit-last` targets the PAT owner's latest comment of any kind, so it would
 * overwrite a human's comment, and a review in between makes it post anew anyway.
 *
 * `gh` caps the attachments per command, so a large gallery is split over several
 * comments, each tagged with the marker and titled "part N of M". Earlier galleries
 * are hidden only after the last part is posted. If a part fails the error is thrown
 * at once: the parts already up stay visible, as does the previous gallery, and the
 * next successful run hides them all. The failing part may be up too, with broken
 * images: once one file has uploaded, `gh` posts the comment before it exits non-zero.
 *
 * When a base render is present its PNGs are already in `outputDir`, so they are
 * attached alongside the head ones and the gallery gains a Before column. A story
 * whose two PNGs are identical is not uploaded, only named under the table; the rest are
 * cropped to their content in place. When all are identical, one comment without images
 * says so and supersedes the earlier galleries.
 *
 * `gh` must be authenticated with `STORYBOOK_SCREENSHOT_PAT` (the user-attachments
 * upload endpoint rejects the Actions `GITHUB_TOKEN` — see docs/authentication.md);
 * the caller provides it via `GH_TOKEN` in the environment.
 */
export function postScreenshotComment(captured: CapturedStory[], options: PostOptions): void {
  const after = writeRenders(captured, options.outputDir, 'after');
  const baseStatus = options.baseStatus ?? 'none';
  const { changed, unchanged } = partitionUnchanged(
    pairRenders(after, options.before ?? []),
    baseStatus,
    (before, head) =>
      sameFile(join(options.outputDir, before.file), join(options.outputDir, head.file)),
  );
  if (unchanged.length > 0)
    console.log(
      `Left ${unchanged.length} unchanged of ${captured.length} captured out of the gallery.`,
    );

  // After the comparison: cropping first would make a story that only moved look unchanged.
  for (const row of changed) cropRow(row, baseStatus, options.outputDir);

  const bodyPath = `${options.outputDir}/comment-body.md`;
  const parts = splitGallery(changed, baseStatus);
  if (parts.length === 0 && unchanged.length > 0) parts.push([]);
  // Posting nothing supersedes nothing: leave the previous gallery visible.
  if (parts.length === 0) return;
  for (const [index, partRows] of parts.entries()) {
    const part = { number: index + 1, total: parts.length };
    const isLast = part.number === part.total;
    writeFileSync(
      bodyPath,
      buildGalleryBody(partRows, {
        marker: options.marker,
        headSha: options.headSha,
        baseStatus,
        baseComplete: options.baseComplete,
        headComplete: options.headComplete,
        // Once per gallery, at its end, however many comments it spans.
        expiryNote: isLast ? options.expiryNote : undefined,
        unchanged: isLast ? unchanged : undefined,
        part: part.total > 1 ? part : undefined,
      }),
      'utf8',
    );
    postComment(partRows, baseStatus, bodyPath, options);
    if (part.total > 1) console.log(`Posted gallery comment ${part.number} of ${part.total}.`);
  }

  hideStaleGalleries(options.repo, options.prNumber, options.marker, parts.length);
}

/**
 * Exact, with no tolerance: the same Chromium encodes both PNGs, so equal pixels are
 * equal bytes, and a real one-character change is smaller than much of the rendering
 * noise a tolerance would be there to absorb (see docs/change-filtering.md).
 */
function sameFile(a: string, b: string): boolean {
  return readFileSync(a).equals(readFileSync(b));
}

/** Crop a row's PNGs in place. Cosmetic, so an image that cannot be cropped is posted whole. */
function cropRow(row: GalleryRow, baseStatus: BaseRenderStatus, outputDir: string): void {
  const paths = rowAttachments(row, baseStatus).map((story) => join(outputDir, story.file));
  try {
    const cropped = cropToContent(paths.map((path) => readFileSync(path)));
    for (const [index, path] of paths.entries()) {
      const image = cropped[index];
      if (image) writeFileSync(path, image);
    }
  } catch (error) {
    console.error(`Could not crop ${row.id}: ${errorMessage(error)}`);
  }
}

/** Post one gallery comment, uploading the PNGs its rows show. */
function postComment(
  rows: GalleryRow[],
  baseStatus: BaseRenderStatus,
  bodyPath: string,
  options: PostOptions,
): void {
  const attachments = rows
    .flatMap((row) => rowAttachments(row, baseStatus))
    .flatMap((story) => ['--attach', `${story.file}#${story.alt}`]);
  const args = ['pr', 'comment', options.prNumber, '--repo', options.repo, '--body-file', bodyPath];

  // Run gh from outputDir so the `--attach` paths are bare filenames. stderr is
  // piped rather than inherited so a thrown error carries it: the caller reads it to
  // tell a rate limit apart from a rejected token.
  execFileSync('gh', [...args, ...attachments], {
    cwd: options.outputDir,
    stdio: ['ignore', 'inherit', 'pipe'],
  });
}
