# Enrolment conformance (machine-user-keys 8.23)

Private Bun workspace holding conformance journey 8.23 of [the Ellmgate documentation](https://docs.ellmgate.ai) and the enrolment lifecycle suite of the [device enrolment lifecycle](https://docs.ellmgate.ai). It drives the real admin console, the real gateway binary and the engine in `serve` mode; propagation timing is described in machine-user-keys.md 6.7.

```bash
bun run test           # harness unit tests, no services
bun run typecheck
bun run test:journey   # the journey; CI only (see below)
```

The journey enrols the machine as root (Linux, `sudo`) or from an elevated Windows runner and writes `/etc/ellmgate`, `%ProgramData%\Ellmgate` and `HKLM\SOFTWARE\Policies\Ellmgate`. It refuses to do so unless `CI=true` and `CONFORMANCE_EPHEMERAL_RUNNER=1`, so it never runs on a developer machine. `.github/workflows/enrollment-conformance.yml` sets the `CONFORMANCE_*` environment (`harness/context.ts`), starts the console and runs it; `CONFORMANCE_REQUIRED=1` turns a skip into a failure. Artefacts (`revocation-propagation.json`, snapshots, proxy exchanges, feed polls, process logs) go to `CONFORMANCE_ARTIFACT_DIR`.
