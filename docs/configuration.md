---
type: Reference
title: Configuration reference
description: Every input to the storybook-tests and storybook-screenshots reusable workflows, with defaults and purpose, plus the one secret the screenshots workflow needs.
tags: [storybook, ci, configuration, inputs]
---

# Configuration reference

Everything project-specific is a workflow input with a sensible default, so a
default-heavy repo adopts with almost no inputs and a divergent repo overrides a
few.

## `storybook-tests.yml` inputs

| Input                 | Default                                    | Purpose                                                        |
| --------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| `package-manager`     | `pnpm`                                     | `pnpm` \| `npm` \| `yarn` — drives install + exec.             |
| `node-version`        | `26.x`                                     | Toolchain version.                                             |
| `test-command`        | `pnpm exec vitest run --project storybook` | The browser test project command.                              |
| `build-command`       | `pnpm build-storybook`                     | Gating production Storybook build.                             |
| `run-build`           | `true`                                     | Whether to also run the gating `build-storybook` job.          |
| `build-needs-browser` | `false`                                    | Provision the Playwright browser in the build job (see below). |
| `browser`             | `chromium`                                 | Playwright browser(s) to install/cache.                        |
| `install-system-deps` | `false`                                    | Also apt-install the browser's system deps (see below).        |
| `change-filter`       | `denylist`                                 | `denylist` (skip docs-only) \| `always` \| `off`.              |

### Browser provisioning and system deps (`install-system-deps`)

Both jobs that need a browser install only the Playwright browser binary
(`playwright install <browser>`) into a cached `~/.cache/ms-playwright`. A cache
hit downloads nothing. They run **no apt install** by default: the `ubuntu-latest`
image already ships every library Chromium needs, and the extra packages
`--with-deps` would add are optional fonts and minor upgrades. Those come from the
Ubuntu apt mirror, which can slow to a trickle without failing, and a trickle used
to stall the job until its timeout cancelled it.

Set `install-system-deps: true` only if your tests need what the image lacks, for
example CJK or other font coverage in a rendered assertion, or a browser other than
Chromium. The step then runs `playwright install --with-deps <browser>` on every
run, which puts the apt mirror back on the job's critical path.

### Rendering the built bundle (`build-needs-browser`)

The `Storybook Build` job is browser-free by default: a compile check needs no
browser, and every consumer that only builds keeps today's cost and its 5-minute
budget untouched.

Set `build-needs-browser: true` when the build gate is _build plus a render
assertion against the built bundle_ — for example a script that serves
`storybook-static/` and mounts a few stories in real Chromium to catch a
tree-shaking regression the compile and the Vitest story suite both miss (the
story suite renders through the dev transform and never invokes `storybook
build`). The job then runs the same cached provisioning the test job uses —
honoring `browser` and `package-manager`, sharing one cache entry — and its
budget rises to 8 minutes to absorb the download:

```yaml
with:
  build-needs-browser: true
  build-command: pnpm build-storybook && node scripts/check-storybook-render.mjs
```

Folding the install into `build-command` instead would work but pays an uncached
~130 MB browser download on every run; the input exists so it does not.

## `storybook-screenshots.yml` inputs

| Input                     | Default                              | Purpose                                                                      |
| ------------------------- | ------------------------------------ | ---------------------------------------------------------------------------- |
| `package-manager`         | `pnpm`                               | `pnpm` \| `npm` \| `yarn` — drives the consumer install + build.             |
| `node-version`            | `26.x`                               | Toolchain version.                                                           |
| `build-command`           | `pnpm build-storybook`               | Produce the static bundle.                                                   |
| `static-dir`              | `storybook-static`                   | Where `index.json` + assets land.                                            |
| `story-globs`             | `src/**/*.stories.@(ts\|tsx)`        | Which files count as stories.                                                |
| `component-globs`         | `src/**/*.@(ts\|tsx)`                | UI files that gate/resolve (see [change-filtering.md](change-filtering.md)). |
| `storybook-config-globs`  | `.storybook/**`                      | Files whose change forces a full capture.                                    |
| `screenshot-resolver`     | `colocation`                         | `colocation` \| `changed-stories-only` \| `all` \| `import-graph`.           |
| `viewport`                | `1280x720`                           | Render size (`WIDTHxHEIGHT`); images are then cropped to their content.      |
| `browser`                 | `chromium`                           | Playwright browser to install/cache.                                         |
| `capture-base`            | `true`                               | Also render the PR base and post Before/After (see below).                   |
| `capture-deadline-ms`     | `240000`                             | Per-render fail-not-cancel budget (keep below the job timeout).              |
| `timeout-minutes`         | `8`                                  | Backstop job timeout when `capture-base` is off.                             |
| `base-timeout-minutes`    | `14`                                 | Backstop job timeout used instead when `capture-base` is on.                 |
| `comment-marker`          | `<!-- storybook-screenshots-bot -->` | Tags each gallery comment so earlier ones are hidden when a new one posts.   |
| `gh-version`              | `2.99.0`                             | Exact `gh` version to install for `--attach` support.                        |
| `pat-expiry-warning-days` | `14`                                 | Warn on the gallery when the PAT expires within this many days.              |

## Cropping

Stories render at the full `viewport`, so responsive layouts behave as they would on
a page of that size. Each image is then cropped to its content plus a 16 px margin, so
a small component is not a speck in a mostly empty thumbnail. A Before/After pair
shares one crop, around the content of both, so the two stay aligned and a component
that only moved still shows it.

An image is cropped only when its whole right and bottom edges are one color, which is
then the background. A dialog over a plain backdrop is cropped to the dialog, and a
full-page story on one flat color to what sits on it. With a full-width header or
footer, or a side panel, a large flat component cannot be told from the page, so the
image is posted whole. If either side of a pair is posted whole, so is the other. The
one layout this misreads is a footer and a right-hand panel in the same flat color,
whose blank parts are trimmed.

A component that stretches to its container keeps the full viewport width and loses
only the empty space below it. Set a narrower `viewport` if its text is too small in
the gallery.

## `capture-base` — the Before/After gallery

By default the workflow renders the PR **base** as well as its head and posts
the gallery as a `Story | Before | After` table, so a reviewer judges a visual
change against what it replaced instead of from memory. To post only the head
screenshots, turn it off:

```yaml
jobs:
  screenshots:
    uses: rmartz/storybook-ci/.github/workflows/storybook-screenshots.yml@<sha> # vX.Y.Z
    secrets: inherit
    with:
      capture-base: false
```

Four things to know:

- **It is best-effort.** The base render happens in a detached worktree at the
  merge base, with its own install and Storybook build. Any failure along that
  path degrades the comment to After-only (with a note saying so) and never
  costs the PR its head screenshots.
- **Only changed stories are posted.** A story whose two renders are identical is
  left out and named in a collapsed "N stories unchanged" line. When nothing
  changed, a single comment says so. See
  [change filtering](change-filtering.md#unchanged-stories-are-left-out).
- **Asymmetric sets are normal.** A story added in the PR has no Before and one
  deleted in the PR has no After; both still get a row, labelled. When a render
  did not finish, the empty cell reads `not captured` rather than claiming the
  story was added or removed.
- **It roughly doubles the job.** That is why the job timeout is
  `base-timeout-minutes` (default `14`) while it is on, and `timeout-minutes`
  (default `8`) applies only to an After-only run. A consumer that raises
  `capture-deadline-ms` must raise `base-timeout-minutes` too — keep it above **twice**
  `capture-deadline-ms` plus both builds, so a slow render still _fails_ (routed
  to fix-review) instead of hitting the job timeout and being _cancelled_. Cropping
  and uploading the images come on top of the capture deadlines, so leave room for them
  when a PR can change hundreds of stories.

## Secret

- **`STORYBOOK_SCREENSHOT_PAT`** — a **fine-grained PAT** scoped to the consuming
  repository with `Pull requests: Read and write` (a classic PAT with `repo` scope
  also works), provided via `secrets: inherit`. The screenshots workflow
  authenticates `gh` with it to upload the gallery images. The whole screenshots job is skipped on fork PRs so
  the PAT is never exposed to fork-authored code. See
  [authentication.md](authentication.md).

## Caller permissions (not an input)

Both workflows need `contents: read` and `packages: read`; the screenshots
workflow also needs `pull-requests: write`. These are set in the **caller's**
`permissions:` block, not passed as inputs. A called workflow can only narrow the
caller's grant, so the scopes we request must all be granted. A caller that omits
one, `packages: read` included, fails the whole run at startup (`startup_failure`,
no jobs) in **every** consumer, with or without an `.npmrc`. See
[consuming.md](consuming.md#diagnosing-a-missing-grant) for how to recognize it,
and [Private-registry dependencies](consuming.md#private-registry-dependencies)
for why the scope exists.

## Storybook telemetry is off (not an input)

Every job that shells out to Storybook — `storybook-tests` and `storybook-build`
in `storybook-tests.yml`, and `screenshots` in `storybook-screenshots.yml` — sets
`STORYBOOK_DISABLE_TELEMETRY: '1'` as a job-level `env`. A consuming repo neither
has to set it nor can turn it back on: CI is not a useful telemetry sample, and
no caller wants the extra network round-trip, so it is fixed behavior rather than
a permanent caller-facing input. The `detect-changes` job never invokes
Storybook, so it does not set it.

## Why inputs, not a config file

This surface is small and flat, so inputs beat a `.storybook-ci.yml` config file:
the caller stays self-documenting, it mirrors the `merge-safety` ergonomics, and
there is no per-check matrix (as `repo-hygiene` has) to justify a file.
