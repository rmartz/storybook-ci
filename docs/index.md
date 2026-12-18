---
okf_version: 0.2
---

# Documentation

Documentation for `storybook-ci`, the fleet's shared Storybook CI, written in
[Open Knowledge Format](okf-format.md).

- [What storybook-ci is](overview.md) — the three concerns it centralizes
  (Chromium provisioning, Storybook tests, per-PR screenshot galleries) and the
  two reusable workflows that deliver them.
- [Adopting it in a consuming repo](consuming.md) — the two thin caller
  workflows, what each removes from a repo's bespoke setup, and how the pins stay
  current.
- [Configuration reference](configuration.md) — every workflow input, its
  default, and what it controls.
- [Change filtering](change-filtering.md) — how changed files map to the stories
  that get screenshotted, the resolver modes, the residual gap of each, and how
  unchanged stories are left out of the gallery.
- [Authentication](authentication.md) — why screenshot posting needs a user-level
  PAT, the tested minimum permissions for a fine-grained one, and how the secret
  reaches the workflow safely.
- [Reusable workflows vs. a composite Action](reusable-workflows-vs-actions.md) —
  why the consumer surface stays two reusable workflows, why the
  `repo-hygiene-action` precedent does not transfer, and what would reopen it.
- [The OKF documentation format](okf-format.md) — how these pages are structured
  and validated in this repo.
