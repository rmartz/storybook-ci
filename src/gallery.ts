/**
 * Pure gallery composition: how a captured story becomes an attachable PNG, how
 * the head and base renders pair up, and what the PR comment body looks like.
 *
 * Kept free of I/O so the Before/After logic — the part with real edge cases
 * (asymmetric sets, a failed base render) — is unit-tested rather than only
 * exercised in CI.
 */
import { createHash } from 'node:crypto';

import type { StoryIndexEntry } from './types.js';

/** Which render a PNG came from. The base render is the "before" side. */
export type GallerySide = 'before' | 'after';

/**
 * Whether the gallery has a base render to show.
 *
 * - `none`: `capture-base` is off — the classic single-column gallery.
 * - `ok`: the base render produced a manifest; show Before/After.
 * - `unavailable`: a base render was requested but did not survive. The head
 *   screenshots are still posted (best-effort base), with a note saying why.
 */
export type BaseRenderStatus = 'none' | 'ok' | 'unavailable';

/** One captured story, resolved to the filename the comment body references. */
export interface RenderedStory {
  id: string;
  title: string;
  name: string;
  /** Bare filename inside the output dir; `gh --attach` rewrites it to a URL. */
  file: string;
  alt: string;
}

/** One gallery line: a story with either side, or both. */
export interface GalleryRow {
  id: string;
  title: string;
  name: string;
  before: RenderedStory | null;
  after: RenderedStory | null;
}

export interface GalleryBodyOptions {
  marker: string;
  headSha: string;
  baseStatus: BaseRenderStatus;
  /**
   * Whether each render captured everything it selected. An empty cell only means
   * "added"/"removed in this PR" when the *other* render is known complete —
   * otherwise the story may simply have failed to screenshot, and saying it was
   * added would be a lie a reviewer acts on.
   */
  baseComplete?: boolean;
  headComplete?: boolean;
  /**
   * Optional one-line PAT-expiry warning from the preflight, rendered as a
   * footer. Empty in the ordinary case — a token with no expiration date, or one
   * expiring beyond the warning threshold.
   */
  expiryNote?: string;
  /** Which comment of a split gallery this is. Unset when one comment holds it all. */
  part?: { number: number; total: number };
  /** Rows left out because both renders match, summarized under the table. */
  unchanged?: GalleryRow[];
}

/** The most `--attach` values `gh` accepts in one command. */
export const MAX_ATTACHMENTS = 50;

/**
 * Longest list of unchanged stories a comment spells out. GitHub rejects a comment
 * over 65,536 characters, and a capture of a whole large Storybook could get there
 * on story names alone; past this the summary gives only the count.
 */
export const MAX_UNCHANGED_LIST_LENGTH = 30_000;

const BEFORE_PREFIX = 'before_';
const NOT_CAPTURED = '_not captured_';

/**
 * Filename + alt text for one captured story. Both sides land in the same output
 * dir (so every `gh --attach` call runs from one cwd), so the base side carries a
 * prefix to keep the two PNGs of a story distinct. The underscore in it is what
 * `fileId` can never produce, so no story's After can land on another's Before.
 */
export function renderedStory(story: StoryIndexEntry, side: GallerySide): RenderedStory {
  const suffix = side === 'before' ? ' (before)' : '';
  return {
    id: story.id,
    title: story.title,
    name: story.name,
    file: `${side === 'before' ? BEFORE_PREFIX : ''}${fileId(story.id)}.png`,
    alt: `${story.title} — ${story.name}${suffix}`.replace(/[#\n\r]/g, ' ').trim(),
  };
}

/**
 * A filename-safe form of a story id. An id that needed sanitizing also gets a hash,
 * because ids that differ only in the replaced characters (two titles in a non-Latin
 * script) would otherwise share a file, and be compared by each other's image.
 */
function fileId(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9-]/g, '-');
  if (safe === id) return id;
  return `${safe}-${createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
}

/**
 * Join the two renders by story id. Asymmetry is normal, not an error: a story
 * added in the PR has no base render, and one deleted in the PR has no head
 * render — both still earn a row, so a reviewer sees what appeared and what left.
 */
export function pairRenders(after: RenderedStory[], before: RenderedStory[]): GalleryRow[] {
  const beforeById = new Map(before.map((story) => [story.id, story]));
  const rows: GalleryRow[] = after.map((story) => ({
    id: story.id,
    title: story.title,
    name: story.name,
    before: beforeById.get(story.id) ?? null,
    after: story,
  }));

  const afterIds = new Set(after.map((story) => story.id));
  for (const story of before) {
    if (afterIds.has(story.id)) continue;
    rows.push({ id: story.id, title: story.title, name: story.name, before: story, after: null });
  }
  return rows;
}

/**
 * Separate the rows worth a reviewer's time from those whose two renders match.
 * Only a row with both sides can be unchanged: a story with one side was added,
 * removed or not captured, which the gallery must still show. Comparing the images
 * is the caller's job, to keep this module free of I/O.
 */
export function partitionUnchanged(
  rows: GalleryRow[],
  baseStatus: BaseRenderStatus,
  rendersMatch: (before: RenderedStory, after: RenderedStory) => boolean,
): { changed: GalleryRow[]; unchanged: GalleryRow[] } {
  const changed: GalleryRow[] = [];
  const unchanged: GalleryRow[] = [];
  for (const row of rows) {
    const isUnchanged =
      baseStatus === 'ok' &&
      row.before !== null &&
      row.after !== null &&
      rendersMatch(row.before, row.after);
    (isUnchanged ? unchanged : changed).push(row);
  }
  return { changed, unchanged };
}

/**
 * The PNGs a row shows, and so the ones to attach. A base render the body is not
 * showing (status `unavailable`) would otherwise upload files nothing links to.
 */
export function rowAttachments(row: GalleryRow, baseStatus: BaseRenderStatus): RenderedStory[] {
  const shown = baseStatus === 'ok' ? [row.before, row.after] : [row.after];
  return shown.filter((story) => story !== null);
}

/**
 * Split the rows over as many comments as `gh`'s attachment limit needs, in order
 * and filling each one. A row is never divided, so a story's Before and After stay
 * side by side. Rows with nothing to show are dropped, so no comment is empty.
 */
export function splitGallery(rows: GalleryRow[], baseStatus: BaseRenderStatus): GalleryRow[][] {
  const parts: GalleryRow[][] = [];
  let attached = 0;
  for (const row of rows) {
    const count = rowAttachments(row, baseStatus).length;
    if (count === 0) continue;
    const current = parts.at(-1);
    if (current && attached + count <= MAX_ATTACHMENTS) {
      current.push(row);
      attached += count;
    } else {
      parts.push([row]);
      attached = count;
    }
  }
  return parts;
}

/**
 * Would the gallery show any image at all? Head screenshots always count; base
 * ones only when the body shows the Before column (`ok`). When every head capture
 * failed and no base render is usable, posting would publish an empty table — and
 * hide the last good gallery behind it — so the caller skips the comment. The job
 * still fails on the incomplete capture.
 */
export function hasGalleryImages(
  afterCount: number,
  beforeCount: number,
  baseStatus: BaseRenderStatus,
): boolean {
  return afterCount > 0 || (baseStatus === 'ok' && beforeCount > 0);
}

/** One PR comment's body, marker first so that a later gallery can hide it. */
export function buildGalleryBody(rows: GalleryRow[], options: GalleryBodyOptions): string {
  const shortSha = options.headSha.slice(0, 7);
  const part = options.part ? ` (part ${options.part.number} of ${options.part.total})` : '';
  const note =
    options.baseStatus === 'unavailable'
      ? '\n> ⚠️ The base-branch render was unavailable for this run — showing the PR render only.\n'
      : '';
  const footer =
    options.baseStatus === 'ok'
      ? `<sub>Generated from commit ${shortSha} — **Before** is the PR base.</sub>`
      : `<sub>Generated from commit ${shortSha}</sub>`;
  // Blank lines on both sides, or the blockquote absorbs its neighbours.
  const expiry = options.expiryNote ? `${options.expiryNote}\n\n` : '';
  const unchanged = options.unchanged?.length ? `${unchangedSummary(options.unchanged)}\n\n` : '';

  return `${options.marker}
## 📸 Storybook Screenshots${part}
${note}
${galleryContent(rows, options)}

${unchanged}${expiry}${footer}`;
}

function galleryContent(rows: GalleryRow[], options: GalleryBodyOptions): string {
  if (rows.length === 0) return noChanges(options);
  return options.baseStatus === 'ok' ? pairedTable(rows, options) : singleTable(rows);
}

function noChanges(options: GalleryBodyOptions): string {
  if (options.baseComplete === false || options.headComplete === false) {
    return '⚠️ Some stories could not be captured. The others look the same as on the PR base.';
  }
  return 'No visual changes: every screenshot is the same as on the PR base.';
}

/** One line with the count, expanding to the story names grouped by component. */
function unchangedSummary(rows: GalleryRow[]): string {
  const count = `${rows.length} ${rows.length === 1 ? 'story' : 'stories'} unchanged`;
  const namesByTitle = new Map<string, string[]>();
  for (const row of rows) {
    namesByTitle.set(row.title, [...(namesByTitle.get(row.title) ?? []), row.name]);
  }
  const list = [...namesByTitle]
    .map(([title, names]) => `- ${codeSpan(title)}: ${names.map(codeSpan).join(', ')}`)
    .join('\n');
  if (list.length > MAX_UNCHANGED_LIST_LENGTH) return `${count}.`;
  // The blank line after <summary> is what makes GitHub render the list as markdown.
  return `<details><summary>${count}</summary>\n\n${list}\n\n</details>`;
}

/**
 * Keep a story name literal. A code span is the one form in which GitHub links no
 * mention or issue and renders no HTML or emphasis; it links them even when escaped.
 */
function codeSpan(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const padding = longestRun > 0 ? ' ' : '';
  return `${fence}${padding}${text.replace(/\s+/g, ' ')}${padding}${fence}`;
}

function singleTable(rows: GalleryRow[]): string {
  const body = rows
    .filter((row) => row.after !== null)
    .map((row) => `| ${label(row)} | ${cell(row.after)} |`)
    .join('\n');
  return `| Story | Preview |\n|---|---|\n${body}`;
}

function pairedTable(rows: GalleryRow[], options: GalleryBodyOptions): string {
  const missingBefore = options.baseComplete === false ? NOT_CAPTURED : '_new in this PR_';
  const missingAfter = options.headComplete === false ? NOT_CAPTURED : '_removed in this PR_';
  const body = rows
    .map(
      (row) =>
        `| ${label(row)} | ${cell(row.before, missingBefore)} | ${cell(row.after, missingAfter)} |`,
    )
    .join('\n');
  return `| Story | Before | After |\n|---|---|---|\n${body}`;
}

function label(row: GalleryRow): string {
  return `**${row.title}** — ${row.name}`;
}

function cell(story: RenderedStory | null, missing = ''): string {
  return story === null ? missing : `![${story.alt}](${story.file})`;
}
