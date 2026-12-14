import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { capturedStderr } from './lib/error-message.js';

/**
 * Whether the screenshot PAT can post the gallery. `missing` (no secret) and
 * `invalid` (set but rejected) are misconfiguration: the job posts a non-blocking
 * advisory comment and still succeeds. `rate-limited` and `unverified` (any other
 * GitHub-side failure) are not the consumer's configuration — the job fails, as
 * it would for any flaky dependency, and a rate limit also gets an advisory.
 */
export type PatStatus = 'ok' | 'missing' | 'invalid' | 'rate-limited' | 'unverified';

/** The statuses that have an advisory comment. */
export type AdvisoryReason = 'missing' | 'invalid' | 'rate-limited';

/**
 * A rejected token, in GitHub's and gh's words. gh's upload errors name the file
 * (`failed to upload before-nav--user-scope.png: …`), so a lone word such as
 * "scope" could come from a story name. Every alternative contains a space, which a
 * gallery filename never does (see `renderedStory`).
 */
const REJECTED_TOKEN =
  /HTTP 40[13]|Bad credentials|Resource not accessible|required scopes?|needs the "[^"]*" scope/i;

/**
 * Classify a failed `gh` call by what gh wrote to stderr. It takes the thrown
 * error rather than a string so that no caller can pass the error's message, whose
 * command line carries story names ("User Scope", "Rate Limit") in `--attach`
 * arguments. A rate limit is checked first: GitHub reports it as an HTTP 403 too,
 * and it is a transient quota problem, not a bad token. Any other 401/403 — bad
 * credentials, a missing scope or permission — is the token being rejected.
 * Everything else (a 5xx, a GraphQL error, the network, a command gh refused to
 * run) is not the token's fault. Pure, so it is unit-tested.
 */
export function classifyGhFailure(error: unknown): 'rate-limited' | 'rejected' | 'github-error' {
  const stderr = capturedStderr(error);
  if (/rate limit/i.test(stderr)) return 'rate-limited';
  if (REJECTED_TOKEN.test(stderr)) return 'rejected';
  return 'github-error';
}

export interface AdvisoryOptions {
  repo: string;
  prNumber: string;
  /** The Actions GITHUB_TOKEN — posts a normal comment (no `--attach` needed). */
  token: string;
  /** Marker tagging the single advisory comment, kept distinct from the gallery's. */
  marker: string;
  docsUrl: string;
}

/** Longest GitHub error quoted in the comment; gh's stderr can run long. */
const MAX_DETAIL_LENGTH = 1500;

const HEADLINES: Record<AdvisoryReason, string> = {
  missing: 'the `STORYBOOK_SCREENSHOT_PAT` secret is **not set**',
  invalid: 'the `STORYBOOK_SCREENSHOT_PAT` secret is **invalid or expired**',
  'rate-limited':
    'the account behind `STORYBOOK_SCREENSHOT_PAT` has **exceeded its GitHub API rate limit**. The token itself is fine',
};

const REMEDIES: Record<AdvisoryReason, string> = {
  missing:
    'This is **advisory only** — it does **not** block the PR. To restore the gallery, set a fine-grained PAT with `Pull requests: Read and write` on this repository as the `STORYBOOK_SCREENSHOT_PAT` secret, then re-run the job.',
  invalid:
    'This is **advisory only** — it does **not** block the PR. To restore the gallery, set a fine-grained PAT with `Pull requests: Read and write` on this repository as the `STORYBOOK_SCREENSHOT_PAT` secret, then re-run the job.',
  'rate-limited':
    'This does **not** block the PR. Re-run the job once the rate limit resets (within the hour).',
};

/**
 * Body of the advisory comment: states that screenshots are configured but the
 * PAT cannot post, that this does not block the PR, and how to fix it. When the
 * reason was inferred from a GitHub error, that error is quoted verbatim — the
 * classification matches on GitHub's wording, so a human reading the comment can
 * spot a message that was misread (e.g. a rate limit reported as a bad token).
 * Pure, so it is unit-tested.
 */
export function buildAdvisoryBody(
  status: AdvisoryReason,
  marker: string,
  docsUrl: string,
  detail = '',
): string {
  const sections = [
    `${marker}\n## 📸 Storybook Screenshots — not posted`,
    `Storybook screenshots are configured for this PR, but the gallery could not be posted because ${HEADLINES[status]}.`,
    `${REMEDIES[status]} See ${docsUrl}.`,
  ];
  const quoted = detail.trim();
  if (quoted) {
    sections.push(
      `GitHub reported:\n\n${fence(truncate(quoted))}\n\nIf that error doesn't match the reason above, storybook-ci misclassified it — please report it.`,
    );
  }
  sections.push('<sub>storybook-ci</sub>');
  return sections.join('\n\n');
}

function truncate(text: string): string {
  return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}…` : text;
}

/** A code fence longer than any backtick run in the text, so it cannot break out. */
function fence(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = '`'.repeat(Math.max(3, longestRun + 1));
  return `${ticks}text\n${text}\n${ticks}`;
}

interface ExistingComment {
  id: number;
  body: string;
}

/** Post or update-in-place the advisory comment, matched by its marker. */
export function postAdvisory(status: AdvisoryReason, options: AdvisoryOptions, detail = ''): void {
  const existingId = findMarkerCommentId(options);
  const body = buildAdvisoryBody(status, options.marker, options.docsUrl, detail);
  const dir = mkdtempSync(join(tmpdir(), 'sb-advisory-'));
  const file = join(dir, 'body.json');
  writeFileSync(file, JSON.stringify({ body }), 'utf8');
  const path =
    existingId !== null
      ? `repos/${options.repo}/issues/comments/${existingId}`
      : `repos/${options.repo}/issues/${options.prNumber}/comments`;
  gh(options.token, ['api', '-X', existingId !== null ? 'PATCH' : 'POST', path, '--input', file]);
}

/** Remove the advisory comment if present — called once the PAT is valid again. */
export function clearAdvisory(options: AdvisoryOptions): void {
  const existingId = findMarkerCommentId(options);
  if (existingId === null) return;
  gh(options.token, ['api', '-X', 'DELETE', `repos/${options.repo}/issues/comments/${existingId}`]);
}

function findMarkerCommentId(options: AdvisoryOptions): number | null {
  // gh --paginate concatenates array pages into a single JSON array.
  const raw = execFileSync(
    'gh',
    ['api', '--paginate', `repos/${options.repo}/issues/${options.prNumber}/comments`],
    { env: { ...process.env, GH_TOKEN: options.token }, encoding: 'utf8' },
  );
  const comments = JSON.parse(raw) as ExistingComment[];
  const match = comments.find((comment) => comment.body?.includes(options.marker));
  return match ? match.id : null;
}

function gh(token: string, args: string[]): void {
  execFileSync('gh', args, { env: { ...process.env, GH_TOKEN: token }, stdio: 'inherit' });
}
