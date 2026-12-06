import type { AllowlistEntry } from "./secret-scan-corpus"

const TEST_SUITE = "test suite: synthetic credentials are fixtures that exercise redaction, auth and DLP paths"
const RUST_INLINE_TESTS =
  "Rust module with an inline #[cfg(test)] block whose fixtures are synthetic credentials (sequential AKIA keys, s3cr3t, hunter2, ABC/XYZ OAuth codes)"

export const TEST_CATEGORY_ALLOWLIST: readonly AllowlistEntry[] = [
  { pattern: "**/*.test.ts", reason: TEST_SUITE },
  { pattern: "**/*.test.tsx", reason: TEST_SUITE },
  { pattern: "**/*.test-support.ts", reason: TEST_SUITE },
  { pattern: "**/*.spec.ts", reason: TEST_SUITE },
  { pattern: "**/*.e2e.ts", reason: TEST_SUITE },
  { pattern: "**/test/**", reason: TEST_SUITE },
  { pattern: "**/tests/**", reason: TEST_SUITE },
  { pattern: "**/e2e/**", reason: TEST_SUITE },
  { pattern: "**/__tests__/**", reason: TEST_SUITE },
  { pattern: "**/*_tests.rs", reason: TEST_SUITE },
  { pattern: "**/tests.rs", reason: TEST_SUITE },
  { pattern: "**/tests_*.rs", reason: TEST_SUITE },
  { pattern: "**/test_support.rs", reason: TEST_SUITE },
  { pattern: "**/*fixture*", reason: "fixture data: synthetic secrets used as test inputs" },
  { pattern: "**/fixtures/**", reason: "fixture data: synthetic secrets used as test inputs" },
  { pattern: "**/*-fixtures/**", reason: "fixture data: synthetic secrets used as test inputs" },
  { pattern: "**/qualification/**", reason: "qualification harness: synthetic credentials prove enforcement" },
  {
    pattern: "**/control-conformance/cases/**",
    reason:
      "conformance cases: synthetic passwords and placeholder provider keys drive the control checks against a throwaway stack",
  },
]

export const FILE_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    pattern: ".github/workflows/admin-console-db-tests.yml",
    reason: "CI workflow that sets synthetic, CI-only gateway service tokens for an ephemeral test stack",
  },
  {
    pattern: ".github/workflows/enterprise-test.yml",
    reason: "CI workflow that sets synthetic, CI-only gateway service tokens for an ephemeral test stack",
    enterpriseOnly: true,
  },
  {
    pattern: ".github/workflows/enrollment-conformance.yml",
    reason: "CI workflow that sets synthetic, CI-only gateway service tokens for an ephemeral test stack",
  },
  {
    pattern: ".github/workflows/mcp-governance-admin-console.yml",
    reason: "CI workflow that sets synthetic, CI-only gateway service tokens for an ephemeral test stack",
  },
  {
    pattern: "ee/gateway-enterprise/scripts/local-db-setup.ts",
    reason: "local-development database bootstrap whose fallback role password is a fixed dev-only default",
    enterpriseOnly: true,
  },
  {
    pattern: "scripts/context-language-e2e/mint-console-session.ts",
    reason: "end-to-end harness that mints a session with a synthetic, non-functional IdP token",
  },
  {
    pattern: "packages/ellmgate-engine/crates/ellmgate-engine/src/enrollment/test_console.rs",
    reason: "test-only enrollment console harness with synthetic enrollment tokens",
  },
  {
    pattern: "packages/admin-console/src/lib/utils/gateway-ops-display.ts",
    reason: "synthetic leak samples used to prove the gateway-ops display redacts secrets",
  },
  { pattern: "packages/gateway/src/content_dlp.rs", reason: RUST_INLINE_TESTS },
  { pattern: "packages/desktop/src-tauri/src/relaunch.rs", reason: RUST_INLINE_TESTS },
  {
    pattern: "packages/ellmgate-engine/crates/ellmgate-engine/src/api_errors/codes.rs",
    reason: "error code registry: the InvalidToken arm names the invalid_token error code, not a credential",
  },
  { pattern: "packages/ellmgate-tui/crates/ellmgate-tui-core/src/tokens.rs", reason: RUST_INLINE_TESTS },
  { pattern: "packages/gateway/src/routes/chat/exact_cache.rs", reason: RUST_INLINE_TESTS },
  { pattern: "packages/gateway/src/routes/mcp_oauth/token.rs", reason: RUST_INLINE_TESTS },
  { pattern: "packages/gateway/src/routes/mcp_oauth/transaction.rs", reason: RUST_INLINE_TESTS },
  { pattern: "packages/gateway/src/routes/mcp_oauth/transaction_sealing.rs", reason: RUST_INLINE_TESTS },
  {
    pattern: "ee/gateway-enterprise/src/hivemind/evidence_summary.rs",
    reason: RUST_INLINE_TESTS,
    enterpriseOnly: true,
  },
  {
    pattern: "packages/platform-core/src/security/config-signature-fixtures/recovery-vectors.json",
    reason: "golden recovery-key vectors: deterministic test-only Ed25519 keys shared with the engine",
  },
  {
    pattern: "packages/platform-core/src/testing/secret-scan-cases.ts",
    reason: "shared both-directions case table: synthetic secrets every scanner must redact or keep",
  },
  {
    pattern: "packages/platform-core/src/testing/secret-scan-leak-corpus.ts",
    reason: "leak corpus: synthetic real-world secret shapes every scanner must remove",
  },
  { pattern: "packages/sandbox-netproxy/src/mitm.rs", reason: RUST_INLINE_TESTS },
]
