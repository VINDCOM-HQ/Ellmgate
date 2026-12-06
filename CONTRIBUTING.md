# Contributing to Ellmgate

Thanks for helping make Ellmgate better. Bug reports, fixes, integrations, documentation and test improvements are all welcome.

Ellmgate Community Edition is **fair-code** software under the [Ellmgate Fair-Code License](./licence.md). The source is open for you to read, run, modify and contribute to. Selling or hosting Ellmgate as a commercial product needs a commercial agreement. Enterprise Edition is a separate commercial product and is not developed in this repository.

## Before you start

- Read the [Code of Conduct](./CODE_OF_CONDUCT.md). It applies to every issue, pull request and discussion.
- Report security problems privately as described in [SECURITY.md](./SECURITY.md), never in a public issue.
- For anything larger than a small fix, open an issue first so we can agree the approach before you write the code.

## How a contribution reaches a release

This repository's `main` branch is where we publish each Ellmgate release. Every release arrives on `main` as one release commit, so the history stays linear and easy to follow.

Because of that, **we never press Merge on a pull request here**. When we accept your pull request, a maintainer imports your commits into the next release instead. The imported commits keep you as their author. On `main` your change arrives inside the release commit, so your pull request and the release link we add to it are the public record of your contribution. Once the release is on `main`, we close your pull request with a comment that links to the release that contains it.

**A pull request closed with a release link was accepted, not rejected.** If we decide not to take a change, we say why in the pull request before we close it.

## Contributor Licence Agreement

Every contributor signs the [Ellmgate Contributor Licence Agreement](./CLA.md) once. The CLA check on your first pull request walks you through it. You keep the copyright in your work. The CLA lets us ship your contribution in both the Community and Enterprise editions.

Make your commits with an email address that is linked to your GitHub account, so the CLA check can match every commit to you.

## Development setup

[DEVELOPMENT.md](./DEVELOPMENT.md) covers prerequisites, installing dependencies and running each part of the platform. The short version:

```bash
bun install
bun turbo typecheck
bun run check:community --static-only
```

## Set up your fork once

1. Fork [VINDCOM-HQ/ellmgate](https://github.com/VINDCOM-HQ/ellmgate) once, and clone your fork.
2. Add this repository as `upstream`:

   ```bash
   git remote add upstream https://github.com/VINDCOM-HQ/ellmgate.git
   ```

3. Keep your fork's `main` in sync with ours. Either press **Sync fork** on your fork's GitHub page, or run:

   ```bash
   git fetch upstream
   git switch main
   git rebase upstream/main
   git push origin main
   ```

You never need to delete and re-create your fork. Do not commit to your fork's `main`; keep it as a clean copy of ours, so syncing it is always a fast-forward.

## Making a change

1. Sync your fork's `main` (above), then create a topic branch from it: `git switch -c fix/short-description main`.
2. Write a failing test first, then the code that makes it pass. Keep tests next to the code they cover (`thing.ts` → `thing.test.ts`).
3. Keep each pull request to one change, and update the documentation that describes the behaviour you changed in the same pull request.
4. Make sure `bun turbo typecheck` passes and the tests for every package you touched pass. For Rust, run `cargo fmt`, `cargo clippy` and `cargo test` in the affected crate.
5. Keep the repository's commit guard passing. `bun install` sets it up, and `bun run guard:setup` sets it up again if you need to; `bun run guard:doctor` tells you whether it is active. It checks staged files for comments, `console.log`, secrets and personal data before each commit, and CI runs the same checks.
6. Push the branch to your fork and open a pull request against `main` in this repository. Use the template, and say what changed, why, and how you tested it.

## Review

- The CLA check runs on your first pull request. Sign by replying to its comment as it asks.
- A maintainer reviews the pull request here, on GitHub, and may ask for changes. Push new commits to the same branch; the pull request updates itself.
- If we ask you to bring your branch up to date, rebase it on our `main` rather than merging `main` into it. We cannot import a pull request that contains merge commits.

  ```bash
  git fetch upstream
  git switch fix/short-description
  git rebase upstream/main
  git push --force-with-lease origin fix/short-description
  ```

- When the change is accepted, a maintainer imports it as described in [How a contribution reaches a release](#how-a-contribution-reaches-a-release), and closes your pull request with a link to the release that contains it.
- After that, sync your fork and delete the topic branch. Start your next change from the updated `main`.

## House rules

These are enforced in review:

- **No comments in source code.** Use clear names and small functions; put the rationale in the pull request description. Licence headers and toolchain directives are the only exceptions.
- **No workarounds.** No `@ts-ignore`, `@ts-expect-error`, `as any` or `eslint-disable`, and no `#[allow(...)]` in Rust. Fix the underlying type or dependency instead.
- **TypeScript:** strict mode, no `any`, Zod for every schema, async/await, and immutable updates.
- **Rust:** no `.unwrap()` in production code. Use `?` with `Result`.
- **Commits** follow `<type>: <description>`, where type is one of `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf` or `ci`.

## Security

- Validate every input on the server, use parameterised queries only, never log secrets or personal data, and never commit credentials.
- Every API endpoint needs tests for 401, 403, CSRF, IDOR and input validation.
- Report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md), not in an issue or a pull request.

## Design

User-facing surfaces use semantic colour tokens (such as `--primary`, `--card` and `--ring`), never raw colour values. The tokens are defined in `packages/admin-console/src/app.css` and `packages/ui/src/theme/`. Reuse the shared components in `packages/ui` before you write a new one.

## Questions

Open a question issue, or email support@vindcom.com.au.
