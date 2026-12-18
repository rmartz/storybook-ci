import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { postScreenshotComment } from '../src/comment.js';
import { MAX_ATTACHMENTS, renderedStory } from '../src/gallery.js';
import type { CapturedStory } from '../src/capture.js';
import type { PostOptions } from '../src/comment.js';
import type { BaseRenderStatus, RenderedStory } from '../src/gallery.js';
import type { PrComment } from '../src/stale-galleries.js';
import type { StoryIndexEntry } from '../src/types.js';

const execFileSync = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ execFileSync }));

const MARKER = '<!-- storybook-screenshots-bot -->';
const EXPIRY = '> ⚠️ The `STORYBOOK_SCREENSHOT_PAT` secret expires in **9 days** (2026-10-01).';

/** A PR comment the fake `gh` holds, with the files attached to it. */
interface PostedComment extends PrComment {
  attached: string[];
}

let outputDir: string;
let prComments: PostedComment[];
/** Makes the nth `gh pr comment` of a run fail; null when every call succeeds. */
let failOnCall: number | null;
/** Whether the failing call still posts, as `gh` does once a file has uploaded. */
let postsBeforeFailing: boolean;
let commentCalls: number;

function valuesOf(args: string[], flag: string): string[] {
  return args.flatMap((arg, index) => (arg === flag ? [args[index + 1] ?? ''] : []));
}

/** Enough of `gh` for a gallery: the attachment limit, posting, listing, hiding. */
function fakeGh(_command: string, args: string[]): string {
  if (args[0] === 'pr') {
    commentCalls += 1;
    const fails = commentCalls === failOnCall;
    if (fails && !postsBeforeFailing) throw new Error('gh failed');
    const attached = valuesOf(args, '--attach').map((value) => value.split('#')[0] ?? '');
    if (attached.length > MAX_ATTACHMENTS)
      throw new Error('`--attach` accepts at most 50 values per command');
    prComments.push({
      id: `comment-${prComments.length + 1}`,
      body: readFileSync(valuesOf(args, '--body-file')[0] ?? '', 'utf8'),
      viewerDidAuthor: true,
      isMinimized: false,
      attached,
    });
    if (fails) throw new Error('gh failed');
    return '';
  }
  if (args.some((arg) => arg.includes('minimizeComment'))) {
    const id = args.at(-1)?.replace('id=', '');
    const comment = prComments.find((candidate) => candidate.id === id);
    if (comment) comment.isMinimized = true;
    return '';
  }
  return JSON.stringify([
    { data: { repository: { pullRequest: { comments: { nodes: prComments } } } } },
  ]);
}

function story(index: number): StoryIndexEntry {
  return {
    id: `story-${index}`,
    name: 'Default',
    title: `Story ${index}`,
    importPath: `./src/story-${index}.stories.tsx`,
    type: 'story',
  };
}

function stories(count: number): StoryIndexEntry[] {
  return Array.from({ length: count }, (_, index) => story(index + 1));
}

/** Put a base render on disk, as the `capture-base` step does. */
function writeBefore(entry: StoryIndexEntry, content: string): RenderedStory {
  const before = renderedStory(entry, 'before');
  writeFileSync(join(outputDir, before.file), content);
  return before;
}

/**
 * One screenshots run. `paired` gives every story a Before render too, which differs
 * from its After except for the first `unchanged` stories.
 */
function run(
  count: number,
  options: Partial<PostOptions> & { paired?: boolean; unchanged?: number } = {},
): void {
  const { paired = false, unchanged = 0, ...overrides } = options;
  commentCalls = 0;
  const captured: CapturedStory[] = stories(count).map((entry) => ({
    story: entry,
    buffer: Buffer.from('png'),
  }));
  postScreenshotComment(captured, {
    repo: 'owner/repo',
    prNumber: '7',
    headSha: 'abcdef1234567890',
    outputDir,
    marker: MARKER,
    before: paired
      ? stories(count).map((entry, index) => writeBefore(entry, index < unchanged ? 'png' : 'old'))
      : [],
    baseStatus: paired ? 'ok' : 'none',
    ...overrides,
  });
}

function attachedCounts(comments = prComments): number[] {
  return comments.map((comment) => comment.attached.length);
}

function visible(): PostedComment[] {
  return prComments.filter((comment) => !comment.isMinimized);
}

beforeEach(() => {
  outputDir = mkdtempSync(join(tmpdir(), 'sb-comment-'));
  prComments = [];
  failOnCall = null;
  postsBeforeFailing = false;
  execFileSync.mockReset().mockImplementation(fakeGh);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  // The stand-in images are not PNGs, so cropping them fails and is reported.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  rmSync(outputDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('postScreenshotComment — the attachment limit', () => {
  it('posts 50 images as one comment, with no part number', () => {
    run(50);
    expect(attachedCounts()).toEqual([50]);
    expect(prComments[0]?.body).toContain('## 📸 Storybook Screenshots\n');
  });

  it('spills the 51st image into a second comment', () => {
    run(51);
    expect(attachedCounts()).toEqual([50, 1]);
    expect(prComments[0]?.body).toContain('## 📸 Storybook Screenshots (part 1 of 2)\n');
    expect(prComments[1]?.body).toContain('## 📸 Storybook Screenshots (part 2 of 2)\n');
  });

  it('posts every image of a gallery well over the limit, each in the comment that shows it', () => {
    run(95, { paired: true });
    expect(attachedCounts()).toEqual([50, 50, 50, 40]);
    expect(new Set(prComments.flatMap((comment) => comment.attached)).size).toBe(190);
    for (const comment of prComments) {
      expect(comment.body.startsWith(MARKER)).toBe(true);
      for (const file of comment.attached) expect(comment.body).toContain(`](${file})`);
    }
  });

  it('puts the expiry warning on the last comment only', () => {
    run(120, { expiryNote: EXPIRY });
    expect(prComments.map((comment) => comment.body.includes(EXPIRY))).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe('postScreenshotComment — unchanged stories', () => {
  it('uploads only the changed pair and names the rest', () => {
    run(60, { paired: true, unchanged: 59 });
    expect(prComments.map((comment) => comment.attached)).toEqual([
      ['before_story-60.png', 'story-60.png'],
    ]);
    expect(prComments[0]?.body).toContain('59 stories unchanged');
    expect(prComments[0]?.body).not.toContain('story-1.png');
  });

  it('summarizes the unchanged stories once, on the last comment', () => {
    run(60, { paired: true, unchanged: 20 });
    expect(attachedCounts()).toEqual([50, 30]);
    expect(prComments.map((comment) => comment.body.includes('20 stories unchanged'))).toEqual([
      false,
      true,
    ]);
  });

  it('still posts added and removed stories', () => {
    const removed = writeBefore(story(99), 'png');
    const kept = writeBefore(story(1), 'png');
    run(2, { baseStatus: 'ok', before: [kept, removed] });
    expect(prComments.map((comment) => comment.attached)).toEqual([
      ['story-2.png', 'before_story-99.png'],
    ]);
    expect(prComments[0]?.body).toContain('1 story unchanged');
  });

  it('replaces the last gallery with one imageless comment when nothing changed', () => {
    run(60, { paired: true });
    run(60, { paired: true, unchanged: 60, expiryNote: EXPIRY });
    expect(attachedCounts(visible())).toEqual([0]);
    expect(visible()[0]?.body).toContain('No visual changes');
    expect(visible()[0]?.body).toContain('60 stories unchanged');
    expect(visible()[0]?.body).toContain(EXPIRY);
  });

  it.each(['none', 'unavailable'] as const)('posts every story when the base is %s', (status) => {
    run(3, { paired: true, unchanged: 3, baseStatus: status });
    expect(attachedCounts()).toEqual([3]);
    expect(prComments[0]?.body).not.toContain('unchanged');
  });
});

describe('postScreenshotComment — cropping', () => {
  /** A 100x100 white render with a black 10x10 square whose left edge is at `x`. */
  function square(x: number): Buffer {
    const png = new PNG({ width: 100, height: 100 });
    png.data.fill(0xff);
    for (let row = 40; row < 50; row += 1) {
      for (let column = x; column < x + 10; column += 1) {
        png.data.fill(0, (row * 100 + column) * 4, (row * 100 + column) * 4 + 3);
      }
    }
    return PNG.sync.write(png);
  }

  /** Post one story with the given sides; return the size of each attached image. */
  function attachedSizes(
    after: Buffer | null,
    before: Buffer | null,
    baseStatus: BaseRenderStatus,
  ) {
    const entry = story(1);
    const rendered = renderedStory(entry, 'before');
    if (before) writeFileSync(join(outputDir, rendered.file), before);
    postScreenshotComment(after ? [{ story: entry, buffer: after }] : [], {
      repo: 'owner/repo',
      prNumber: '7',
      headSha: 'abcdef1234567890',
      outputDir,
      marker: MARKER,
      before: before ? [rendered] : [],
      baseStatus,
    });
    return (prComments[0]?.attached ?? []).map((file) => {
      const { width, height } = PNG.sync.read(readFileSync(join(outputDir, file)));
      return `${file} ${width}x${height}`;
    });
  }

  it('posts a story that only moved, with both sides cropped alike', () => {
    expect(attachedSizes(square(50), square(30), 'ok')).toEqual([
      'before_story-1.png 62x42',
      'story-1.png 62x42',
    ]);
  });

  it('crops a story with one side to that side', () => {
    expect(attachedSizes(square(50), null, 'ok')).toEqual(['story-1.png 42x42']);
    prComments = [];
    expect(attachedSizes(null, square(30), 'ok')).toEqual(['before_story-1.png 42x42']);
  });

  it('ignores a Before the gallery does not show', () => {
    expect(attachedSizes(square(50), square(30), 'unavailable')).toEqual(['story-1.png 42x42']);
  });

  it('posts the full screenshot when it cannot be cropped', () => {
    run(1);
    expect(attachedCounts()).toEqual([1]);
    expect(readFileSync(join(outputDir, 'story-1.png'), 'utf8')).toBe('png');
  });
});

describe('postScreenshotComment — superseding earlier galleries', () => {
  it('leaves the last gallery visible when there is nothing to post', () => {
    run(10);
    run(0);
    expect(attachedCounts(visible())).toEqual([10]);
  });

  it('keeps every comment of a split gallery visible', () => {
    run(120);
    expect(attachedCounts(visible())).toEqual([50, 50, 20]);
  });

  it('hides all of the last gallery when a re-run needs fewer comments', () => {
    run(120);
    run(10);
    expect(attachedCounts(visible())).toEqual([10]);
  });

  it('hides the last gallery when a re-run needs more comments', () => {
    run(10);
    run(120);
    expect(attachedCounts(visible())).toEqual([50, 50, 20]);
  });
});

describe('postScreenshotComment — a failure partway through', () => {
  // classifyGhFailure reads only stderr, which execFileSync captures only when piped.
  it("pipes gh's stderr so the caller can classify the failure", () => {
    run(1);
    expect(execFileSync.mock.calls[0]?.[2]).toMatchObject({ stdio: ['ignore', 'inherit', 'pipe'] });
  });

  it('throws, stops, and hides nothing', () => {
    run(10);
    failOnCall = 2;
    expect(() => run(120)).toThrow('gh failed');
    expect(attachedCounts(visible())).toEqual([10, 50]);
    expect(commentCalls).toBe(2);
  });

  it('is cleaned up by the next run that succeeds, even a part posted as it failed', () => {
    run(10);
    failOnCall = 2;
    postsBeforeFailing = true;
    expect(() => run(120)).toThrow('gh failed');
    expect(attachedCounts(visible())).toEqual([10, 50, 50]);
    failOnCall = null;
    run(60);
    expect(attachedCounts(visible())).toEqual([50, 10]);
  });
});
