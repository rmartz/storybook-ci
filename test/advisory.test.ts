import { describe, expect, it } from 'vitest';

import { buildAdvisoryBody, classifyGhFailure } from '../src/advisory.js';

const MARKER = '<!-- storybook-screenshots-advisory -->';
const DOCS = 'https://example.test/authentication.md';

describe('buildAdvisoryBody', () => {
  it('leads with the marker so the comment updates in place', () => {
    expect(buildAdvisoryBody('missing', MARKER, DOCS).startsWith(MARKER)).toBe(true);
  });

  it('names the missing case and stays non-blocking', () => {
    const body = buildAdvisoryBody('missing', MARKER, DOCS);
    expect(body).toContain('not set');
    expect(body).toContain('does **not** block');
    expect(body).toContain('STORYBOOK_SCREENSHOT_PAT');
    expect(body).toContain(DOCS);
  });

  it('names the invalid case distinctly', () => {
    const body = buildAdvisoryBody('invalid', MARKER, DOCS);
    expect(body).toContain('invalid or expired');
    expect(body).not.toContain('not set');
  });

  it('names the rate-limited case without blaming the token', () => {
    const body = buildAdvisoryBody('rate-limited', MARKER, DOCS);
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain('rate limit');
    expect(body).toContain('does **not** block');
    expect(body).not.toContain('invalid or expired');
  });
});

describe('buildAdvisoryBody — quoted GitHub error', () => {
  it('omits the error block when there is no error (e.g. a missing secret)', () => {
    expect(buildAdvisoryBody('missing', MARKER, DOCS)).not.toContain('GitHub reported');
  });

  it('quotes the error verbatim so a misclassification is visible', () => {
    const detail = 'GraphQL: API rate limit already exceeded for user ID 1032849.';
    const body = buildAdvisoryBody('invalid', MARKER, DOCS, detail);
    expect(body).toContain('GitHub reported');
    expect(body).toContain(detail);
    expect(body).toContain('misclassified');
    expect(body.endsWith('<sub>storybook-ci</sub>')).toBe(true);
  });

  it('fences the error so backticks in it cannot break out', () => {
    const body = buildAdvisoryBody('invalid', MARKER, DOCS, 'bad ```` token');
    expect(body).toContain('`````text\nbad ```` token\n`````');
  });

  it('truncates a very long error', () => {
    const body = buildAdvisoryBody('invalid', MARKER, DOCS, 'x'.repeat(5000));
    expect(body).toContain(`${'x'.repeat(1500)}…`);
    expect(body).not.toContain('x'.repeat(1501));
  });
});

/** What `execFileSync` throws: the command line in the message, gh's words in stderr. */
function ghError(stderr: string, args = 'api -i user'): Error {
  return Object.assign(new Error(`Command failed: gh ${args}\n${stderr}`), { stderr });
}

describe('classifyGhFailure', () => {
  it('recognizes GraphQL, REST, upload, and secondary rate limits', () => {
    for (const stderr of [
      'GraphQL: API rate limit already exceeded for user ID 1032849.',
      'HTTP 403: API rate limit exceeded for user ID 1.',
      'HTTP 403: You have exceeded a secondary rate limit.',
      'could not upload a.png: rate limited; retry after 60 seconds',
    ])
      expect(classifyGhFailure(ghError(stderr))).toBe('rate-limited');
  });

  it('treats bad credentials and missing permissions or scopes as a rejected token', () => {
    for (const stderr of [
      'HTTP 401: Bad credentials (https://api.github.com/user)',
      'HTTP 403: Resource not accessible by personal access token',
      'GraphQL: Your token has not been granted the required scopes to execute this query.',
      'This API operation needs the "repo" scope. To request it, run:  gh auth refresh -s repo',
    ])
      expect(classifyGhFailure(ghError(stderr))).toBe('rejected');
  });

  it('treats anything else as GitHub failing, not the token', () => {
    for (const stderr of [
      'HTTP 502: Bad Gateway',
      'GraphQL: Something went wrong while executing your query.',
      'error connecting to api.github.com',
    ])
      expect(classifyGhFailure(ghError(stderr))).toBe('github-error');
  });
});

describe('classifyGhFailure — story names', () => {
  const args = (alt: string) => `pr comment 692 --attach nav-drawer--x.png#Nav/Drawer — ${alt}`;

  // Seen in the wild: a "User Scope" story turned this error into an invalid-token advisory.
  it('ignores a story name in the command line that reads like a token or quota error', () => {
    const stderr = '`--attach` accepts at most 50 values per command';
    for (const alt of ['User Scope Empty', 'Rate Limit Banner', 'HTTP 403', 'Bad credentials'])
      expect(classifyGhFailure(ghError(stderr, args(alt)))).toBe('github-error');
  });

  it('ignores the command line when gh said nothing on stderr', () => {
    expect(classifyGhFailure(ghError('', args('User Scope Empty')))).toBe('github-error');
    expect(classifyGhFailure(new Error(`Command failed: gh ${args('Rate Limit')}`))).toBe(
      'github-error',
    );
  });

  it('ignores a story name in the filename gh quotes back', () => {
    for (const file of ['before_nav--user-scope.png', 'nav--rate-limit.png', 'nav--http-403.png'])
      expect(classifyGhFailure(ghError(`failed to upload ${file}: HTTP 502: Bad Gateway`))).toBe(
        'github-error',
      );
  });
});
