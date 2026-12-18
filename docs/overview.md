---
type: Reference
title: What storybook-ci is
description: The shared Storybook CI action — Chromium provisioning, Storybook tests, and per-PR screenshot galleries — delivered as two reusable workflows a fleet repo pins by SHA.
tags: [storybook, ci, screenshots, overview]
---

# What storybook-ci is

`storybook-ci` extracts the Storybook CI tooling that was duplicated per-repo
across the fleet's Next.js projects into one shared repository. It handles three
concerns behind two reusable workflows a consuming repo pins by SHA:

1. **Chromium/Playwright provisioning** — download + cache the browser binary,
   keyed on the lockfile with a prefix restore-key, retrying transient CDN/apt
   failures.
2. **Storybook interaction/render tests** — the vitest browser project, plus an
   optional gating `build-storybook`.
3. **Per-PR screenshot galleries** — screenshot the stories a PR's changes touch
   and post them as a PR comment whose images are GitHub **user-attachments**
   uploaded by `gh --attach`. Each run posts a fresh gallery and hides the
   earlier ones as outdated, so one stays expanded. A gallery of more than 50
   images is [split over several comments](#galleries-over-50-images-screenshots).
   By default (`capture-base`) the gallery renders the PR base too, Before and
   After side by side, and leaves out the stories that
   [did not change](change-filtering.md#unchanged-stories-are-left-out). Images are
   [cropped to their content](configuration.md#cropping).

The goal is that a repo adopts all three with a handful of caller lines, and the
subtle operational reasoning — concurrency, fail-vs-cancel, deadlines, fork
exclusion, story-change gating — lives **once** here instead of drifting across
copies.

## The two reusable workflows

| Workflow                                                                      | Gating?      | Trigger permissions                       | Secrets                                 | What it does                                                                                                              |
| ----------------------------------------------------------------------------- | ------------ | ----------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [`storybook-tests.yml`](../.github/workflows/storybook-tests.yml)             | **gating**   | `contents: read`                          | none                                    | Runs the browser test project and (optionally) the gating `build-storybook`. Change-gated by a `detect-changes` denylist. |
| [`storybook-screenshots.yml`](../.github/workflows/storybook-screenshots.yml) | **advisory** | `contents: read` + `pull-requests: write` | fine-grained PAT via `secrets: inherit` | Builds Storybook, screenshots the resolved-changed stories, posts the gallery via `gh --attach`.                          |

A consuming repo may adopt either or both. See [consuming.md](consuming.md).

## Why a reusable workflow, not a composite action

Two things decide it. First, the screenshots workflow needs a **user-level PAT**
(the GitHub user-attachments upload endpoint rejects the Actions `GITHUB_TOKEN` —
see [authentication.md](authentication.md)), and `secrets: inherit` on a reusable
workflow passes it cleanly where a composite action would force it into an
explicit `with:` input. Second, the most valuable thing to centralize is the
~50 lines of subtle operational reasoning (triggers, concurrency, fork-skip,
fail-not-cancel) — which only a reusable workflow, owning its own job, captures.
A composite action leaves all of that in each caller.

## Fail, don't cancel (screenshots)

The capture script enforces its own `capture-deadline-ms` wall-clock budget, set
below the job's `timeout-minutes`, and exits non-zero on the deadline or a broken
story. That is deliberate: a job that hits `timeout-minutes` is _cancelled_ (which
the PR coordinator escalates to a human), whereas a non-zero exit is a _failure_
(auto-routed to fix-review, where an agent can fix a slow or broken story). The
job's `continue-on-error` keeps that failure non-blocking for the merge.

A failed capture still posts whatever it did get. But when **no** head story
screenshots and no Before render is usable, there is nothing to show: the job
fails without posting, and any previous gallery comment is left as it was rather
than overwritten with an empty table.

The corollary: consumer **misconfiguration** is neither a failure nor a
cancellation. A missing or invalid `STORYBOOK_SCREENSHOT_PAT` posts an advisory
comment for a human and lets the job succeed with a warning, while a GitHub-side
failure (rate limit, outage) still fails — see
[authentication](authentication.md#missing-or-invalid-pat--advisory-never-red).

## One visible gallery (screenshots)

Every gallery comment leads with the `comment-marker`. After posting a new
gallery, the job lists the PR's comments and minimizes, as **outdated**, every
comment of an earlier gallery: one that the PAT's own account posted and that
_starts_ with the marker. Someone else's comment, or one that merely quotes the
marker, is never hidden. Hiding is best-effort: if it fails the job logs a
warning and still succeeds, since the new gallery is already up.

The gallery is not edited in place. `gh pr comment --edit-last` targets the PAT
owner's latest comment of any kind, so it could overwrite a human comment, and a
review posted in between makes it start a new comment anyway.

## Galleries over 50 images (screenshots)

`gh` accepts at most 50 `--attach` values per command, so a gallery with more
images than that is posted as several comments, titled `part 1 of 3` and so on.
A story's Before and After always share a comment. Each part leads with the
`comment-marker`; a PAT-expiry warning and the list of unchanged stories appear
once, on the last part.

Earlier galleries are hidden only after the last part is posted, and all of their
comments are hidden, whether this run needed more comments or fewer. If a part
fails, the run stops there and hides nothing: the parts already up stay visible
next to the previous gallery. The failing part may be among them with some images
broken, because `gh` posts the comment once any of its files has uploaded. The
next successful run hides them all.

## Best-effort Before render (screenshots)

`capture-base` (on by default) adds a second render — the PR's base, built in a detached worktree
at the merge base — so the gallery can pair each story's old and new rendering.
It is deliberately best-effort and the asymmetry of the two sides is expected,
not an error:

- Every step of the base path is isolated: a base branch that will not install or
  build costs the PR its Before column and nothing else. The head screenshots are
  captured and posted regardless, with a note explaining the gap.
- A story added in the PR has no Before; one deleted has no After. The base-side
  file list is taken from `git diff --name-status`, whose second field is the
  **pre-rename** path, so a renamed story still finds itself in the base
  `index.json` instead of silently losing its Before.
- Two renders need roughly twice the budget, so the job timeout switches to
  `base-timeout-minutes` — see [configuration.md](configuration.md).

## This repo is CI-only and unpublished

Unlike `@rmartz/merge-safety` (a published package with a dual CLI life), the
capture logic here has no local-run life — it is CI-only, so it ships **no npm
package**. The screenshots workflow checks this repo out at its own pinned SHA,
builds the bundle, and runs it. Releases exist purely so Dependabot's
github-actions ecosystem can bump the `@<sha>` pins consumers put on the two
workflows.
