import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { captureStories } from '../src/capture.js';

const page = vi.hoisted(() => ({
  setViewportSize: vi.fn(),
  goto: vi.fn(),
  waitForSelector: vi.fn(),
  waitForFunction: vi.fn(),
  screenshot: vi.fn(),
  close: vi.fn(),
}));
vi.mock('playwright', () => ({
  chromium: { launch: async () => ({ newPage: async () => page, close: async () => undefined }) },
}));

const STORY = {
  id: 'x--a',
  name: 'A',
  title: 'X',
  importPath: './x.stories.tsx',
  type: 'story' as const,
};

let staticDir: string;

beforeEach(() => {
  staticDir = mkdtempSync(join(tmpdir(), 'sb-capture-'));
  writeFileSync(join(staticDir, 'iframe.html'), '');
  for (const method of Object.values(page)) method.mockReset().mockResolvedValue(undefined);
  page.screenshot.mockResolvedValue(Buffer.from('png'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  rmSync(staticDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function capture() {
  const viewport = { width: 100, height: 100 };
  return captureStories([STORY], { staticDir, port: 0, viewport, deadlineMs: 10_000 });
}

// Either one missing makes unchanged stories differ between the base and head renders.
it('settles the play function and CSS animations before the screenshot', async () => {
  await capture();
  expect(page.screenshot).toHaveBeenCalledWith({ type: 'png', animations: 'disabled' });
  expect(page.waitForFunction.mock.invocationCallOrder[0]).toBeLessThan(
    page.screenshot.mock.invocationCallOrder[0] ?? 0,
  );
});

it('still captures a story whose play function never finishes', async () => {
  page.waitForFunction.mockRejectedValue(new Error('timeout'));
  const outcome = await capture();
  expect(outcome).toMatchObject({ failed: 0, captured: [{ story: STORY }] });
});
