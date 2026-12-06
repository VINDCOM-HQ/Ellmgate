### What does this PR do?

Describe the problem, the change you made and why it works. If part of the change is not fully understood, say so, so a reviewer knows where to look.

### How did you verify it?

List the commands you ran and the tests you added or changed.

### Checklist

- [ ] I have signed the [Contributor Licence Agreement](../CLA.md) (the CLA check prompts on the first pull request).
- [ ] Tests were written first and sit next to the code they cover; the tests for every touched package pass.
- [ ] `bun turbo typecheck` passes; for Rust, `cargo fmt`, `cargo clippy --locked -- -D warnings` and `cargo test --locked` pass in each touched crate.
- [ ] No comments in source code (licence headers and toolchain directives only).
- [ ] No `console.log` in production code, and no `@ts-ignore`, `@ts-expect-error`, `as any`, `eslint-disable` or `#[allow(...)]`.
- [ ] Inputs are validated on the server, no secrets or personal data are logged or committed, and new endpoints have 401, 403, CSRF, IDOR and input validation tests.
- [ ] The documentation that describes the changed behaviour is updated in this pull request (or the description says why none is needed).
- [ ] The pre-commit guard passes (`bun run guard:doctor` shows whether it is active).
- [ ] The branch is rebased on `main` and has no merge commits.
