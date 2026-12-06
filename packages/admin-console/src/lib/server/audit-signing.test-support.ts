import { mock } from "bun:test"

export const TEST_AUDIT_SIGNING_KEY = "unit-test-audit-signing-key"

export function mockAuditSigningKey(key: string | null = TEST_AUDIT_SIGNING_KEY): void {
  mock.module("#lib/server/signing-secret.ts", () => ({
    loadAuditSigningKey: async () => key,
    getAuditSigningKeyFromRow: async () => key,
    generateAuditSigningKey: async () => ({ plaintext: TEST_AUDIT_SIGNING_KEY, encrypted: "test-encrypted-audit-key" }),
  }))
}
