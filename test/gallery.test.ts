import { describe, expect, it } from 'vitest';

import {
  buildGalleryBody,
  hasGalleryImages,
  MAX_UNCHANGED_LIST_LENGTH,
  pairRenders,
  renderedStory,
  splitGallery,
} from '../src/gallery.js';
import type { GallerySide, RenderedStory } from '../src/gallery.js';
import type { StoryIndexEntry } from '../src/types.js';

const MARKER = '<!-- storybook-screenshots-bot -->';
const SHA = 'abcdef1234567890';

function entry(id: string, overrides: Partial<StoryIndexEntry> = {}): StoryIndexEntry {
  return {
    id,
    name: 'Default',
    title: 'Components/Button',
    importPath: `./src/${id}.stories.tsx`,
    type: 'story',
    ...overrides,
  };
}

function rendered(
  id: string,
  side: GallerySide,
  overrides: Partial<StoryIndexEntry> = {},
): RenderedStory {
  return renderedStory(entry(id, overrides), side);
}

describe('renderedStory', () => {
  it('names the head render after the story id', () => {
    const story = rendered('components-button--default', 'after');
    expect(story.file).toBe('components-button--default.png');
    expect(story.alt).toBe('Components/Button — Default');
  });

  it('prefixes the base render so both sides coexist in one output dir', () => {
    const story = rendered('components-button--default', 'before');
    expect(story.file).toBe('before_components-button--default.png');
    expect(story.alt).toContain('(before)');
  });

  it('sanitizes an id that is not filename-safe', () => {
    expect(rendered('a/b:c', 'after').file).toMatch(/^a-b-c-[0-9a-f]{8}\.png$/);
  });

  it('never gives two stories, or two sides, the same file', () => {
    const files = ['ボタン--a', 'カード--a', 'x', 'before-x'].flatMap((id) => [
      rendered(id, 'before').file,
      rendered(id, 'after').file,
    ]);
    expect(new Set(files).size).toBe(files.length);
  });

  it('strips characters that would break the alt text out of its markdown', () => {
    const story = rendered('x', 'after', { title: 'A#B', name: 'C\nD' });
    expect(story.alt).not.toContain('#');
    expect(story.alt).not.toContain('\n');
  });
});

describe('pairRenders', () => {
  it('pairs the two sides of a story present in both renders', () => {
    const rows = pairRenders([rendered('a', 'after')], [rendered('a', 'before')]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.before?.file).toBe('before_a.png');
    expect(rows[0]?.after?.file).toBe('a.png');
  });

  it('leaves a story new in the PR with no before side', () => {
    const rows = pairRenders([rendered('new', 'after')], [rendered('old', 'before')]);
    const newRow = rows.find((row) => row.id === 'new');
    expect(newRow?.before).toBeNull();
    expect(newRow?.after).not.toBeNull();
  });

  it('keeps a story deleted in the PR as a before-only row', () => {
    const rows = pairRenders([rendered('kept', 'after')], [rendered('gone', 'before')]);
    const goneRow = rows.find((row) => row.id === 'gone');
    expect(goneRow?.after).toBeNull();
    expect(goneRow?.before?.file).toBe('before_gone.png');
  });

  it('orders head stories first and appends the before-only ones', () => {
    const rows = pairRenders(
      [rendered('a', 'after'), rendered('b', 'after')],
      [rendered('b', 'before'), rendered('z', 'before')],
    );
    expect(rows.map((row) => row.id)).toEqual(['a', 'b', 'z']);
  });

  it('returns after-only rows when there is no base render at all', () => {
    const rows = pairRenders([rendered('a', 'after')], []);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.before).toBeNull();
  });
});

describe('buildGalleryBody', () => {
  const pair = pairRenders([rendered('a', 'after')], [rendered('a', 'before')]);
  const single = pairRenders([rendered('a', 'after')], []);

  it('leads with the marker so earlier galleries can be hidden', () => {
    const body = buildGalleryBody(single, { marker: MARKER, headSha: SHA, baseStatus: 'none' });
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain('abcdef1');
  });

  it('keeps the single-column gallery when the base render was not requested', () => {
    const body = buildGalleryBody(single, { marker: MARKER, headSha: SHA, baseStatus: 'none' });
    expect(body).toContain('| Story | Preview |');
    expect(body).not.toContain('Before');
  });

  it('shows Before and After side by side once the base render is available', () => {
    const body = buildGalleryBody(pair, { marker: MARKER, headSha: SHA, baseStatus: 'ok' });
    expect(body).toContain('| Story | Before | After |');
    expect(body).toContain('![Components/Button — Default (before)](before_a.png)');
    expect(body).toContain('![Components/Button — Default](a.png)');
  });

  it('labels the missing side of an asymmetric pair', () => {
    const rows = pairRenders([rendered('new', 'after')], [rendered('gone', 'before')]);
    const body = buildGalleryBody(rows, { marker: MARKER, headSha: SHA, baseStatus: 'ok' });
    expect(body).toContain('new in this PR');
    expect(body).toContain('removed in this PR');
  });

  it('does not claim a story was added when the base render was incomplete', () => {
    const rows = pairRenders([rendered('new', 'after')], [rendered('other', 'before')]);
    const body = buildGalleryBody(rows, {
      marker: MARKER,
      headSha: SHA,
      baseStatus: 'ok',
      baseComplete: false,
    });
    expect(body).not.toContain('new in this PR');
    expect(body).toContain('not captured');
  });

  it('does not claim a story was removed when the head render was incomplete', () => {
    const rows = pairRenders([], [rendered('gone', 'before')]);
    const body = buildGalleryBody(rows, {
      marker: MARKER,
      headSha: SHA,
      baseStatus: 'ok',
      headComplete: false,
    });
    expect(body).not.toContain('removed in this PR');
    expect(body).toContain('not captured');
  });

  it('degrades to the single-column gallery and says so when the base render failed', () => {
    const body = buildGalleryBody(single, {
      marker: MARKER,
      headSha: SHA,
      baseStatus: 'unavailable',
    });
    expect(body).toContain('| Story | Preview |');
    expect(body).toMatch(/base.*unavailable/i);
  });
});

describe('buildGalleryBody PAT-expiry footer', () => {
  const single = pairRenders([rendered('a', 'after')], []);
  const notice = '> ⚠️ The `STORYBOOK_SCREENSHOT_PAT` secret expires in **9 days** (2026-10-01).';

  // The ordinary case: a token with no expiration, or expiry beyond the window.
  it('adds no footer when there is no expiry notice', () => {
    const body = buildGalleryBody(single, { marker: MARKER, headSha: SHA, baseStatus: 'none' });
    expect(body).not.toContain('⚠️');
    expect(body).toContain('|\n\n<sub>Generated');
  });

  it('appends the expiry notice as a blockquote footer above the commit line', () => {
    const body = buildGalleryBody(single, {
      marker: MARKER,
      headSha: SHA,
      baseStatus: 'none',
      expiryNote: notice,
    });
    expect(body.indexOf(notice)).toBeGreaterThan(body.indexOf('a.png'));
    expect(body.indexOf(notice)).toBeLessThan(body.indexOf('<sub>Generated'));
    // Blank lines on both sides, or the blockquote absorbs its neighbours.
    expect(body).toContain(`\n\n${notice}\n\n`);
  });

  it('keeps the notice in the Before/After gallery too', () => {
    const pair = pairRenders([rendered('a', 'after')], [rendered('a', 'before')]);
    const body = buildGalleryBody(pair, {
      marker: MARKER,
      headSha: SHA,
      baseStatus: 'ok',
      expiryNote: notice,
    });
    expect(body).toContain(`\n\n${notice}\n\n<sub>Generated`);
  });

  it('treats an empty notice as no notice', () => {
    const options = { marker: MARKER, headSha: SHA, baseStatus: 'none' as const };
    expect(buildGalleryBody(single, { ...options, expiryNote: '' })).toBe(
      buildGalleryBody(single, options),
    );
  });
});

describe('buildGalleryBody unchanged summary', () => {
  const options = { marker: MARKER, headSha: SHA, baseStatus: 'ok' as const };
  const changed = pairRenders([rendered('a', 'after')], [rendered('a', 'before')]);
  const row = (id: string, overrides: Partial<StoryIndexEntry>) => ({
    id,
    title: overrides.title ?? 'Components/Button',
    name: overrides.name ?? 'Default',
    before: rendered(id, 'before', overrides),
    after: rendered(id, 'after', overrides),
  });

  it('lists the names by component in a collapsed block below the table', () => {
    const unchanged = [
      row('b', { title: 'Card', name: 'Empty' }),
      row('c', { title: 'List', name: 'Long' }),
      row('d', { title: 'Card', name: 'Full' }),
    ];
    const body = buildGalleryBody(changed, { ...options, unchanged });
    expect(body).toContain(
      '|\n\n<details><summary>3 stories unchanged</summary>\n\n- `Card`: `Empty`, `Full`\n- `List`: `Long`\n\n</details>\n\n<sub>',
    );
  });

  it('gives only the count when the names would crowd the comment limit', () => {
    const name = 'x'.repeat(MAX_UNCHANGED_LIST_LENGTH);
    const body = buildGalleryBody(changed, { ...options, unchanged: [row('b', { name })] });
    expect(body).toContain('1 story unchanged.');
    expect(body.length).toBeLessThan(1_000);
  });

  it('keeps a name literal instead of letting GitHub render it', () => {
    const unchanged = [row('b', { title: 'A_b', name: 'With <Icon> @someone #12' })];
    expect(buildGalleryBody(changed, { ...options, unchanged })).toContain(
      '- `A_b`: `With <Icon> @someone #12`\n',
    );
    const ticked = [row('b', { name: 'Has `ticks`' })];
    expect(buildGalleryBody(changed, { ...options, unchanged: ticked })).toContain(
      ': `` Has `ticks` ``\n',
    );
  });

  it('says so when nothing changed, and when that claim is partial', () => {
    const unchanged = [row('b', {})];
    const body = buildGalleryBody([], { ...options, unchanged });
    expect(body).toContain('No visual changes');
    expect(body).not.toContain('| Story |');
    const partial = buildGalleryBody([], { ...options, unchanged, headComplete: false });
    expect(partial).toContain('Some stories could not be captured.');
    expect(partial).not.toContain('No visual changes');
  });
});

describe('splitGallery', () => {
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);
  const renders = (names: string[], side: GallerySide) => names.map((id) => rendered(id, side));
  const sizes = (parts: unknown[][]) => parts.map((part) => part.length);

  it('splits single-column rows only past 50', () => {
    expect(sizes(splitGallery(pairRenders(renders(ids('a', 50), 'after'), []), 'none'))).toEqual([
      50,
    ]);
    expect(sizes(splitGallery(pairRenders(renders(ids('a', 51), 'after'), []), 'none'))).toEqual([
      50, 1,
    ]);
  });

  it('moves a whole pair to the next comment rather than divide it', () => {
    // 49 new stories, then a pair: its Before would fit in the first comment, not both.
    const after = renders([...ids('new', 49), 'pair'], 'after');
    const parts = splitGallery(pairRenders(after, [rendered('pair', 'before')]), 'ok');
    expect(sizes(parts)).toEqual([49, 1]);
    expect(parts[1]?.[0]?.before?.file).toBe('before_pair.png');
    expect(parts[1]?.[0]?.after?.file).toBe('pair.png');
  });

  it('ignores base renders the body does not show', () => {
    const rows = pairRenders(renders(ids('a', 50), 'after'), [
      ...renders(ids('a', 50), 'before'),
      ...renders(ids('gone', 60), 'before'),
    ]);
    expect(sizes(splitGallery(rows, 'unavailable'))).toEqual([50]);
  });
});

describe('hasGalleryImages', () => {
  it('is false when every head capture failed and there is no base render', () => {
    expect(hasGalleryImages(0, 0, 'none')).toBe(false);
    expect(hasGalleryImages(0, 0, 'ok')).toBe(false);
  });

  it('ignores base PNGs the body would not show', () => {
    // An unavailable base render is not shown, so it cannot rescue an empty head.
    expect(hasGalleryImages(0, 3, 'unavailable')).toBe(false);
    expect(hasGalleryImages(0, 3, 'none')).toBe(false);
  });

  it('is true with any head screenshot', () => {
    expect(hasGalleryImages(1, 0, 'none')).toBe(true);
    expect(hasGalleryImages(2, 0, 'unavailable')).toBe(true);
  });

  it('is true with a usable base render alone (e.g. a PR that deletes stories)', () => {
    expect(hasGalleryImages(0, 2, 'ok')).toBe(true);
  });
});
