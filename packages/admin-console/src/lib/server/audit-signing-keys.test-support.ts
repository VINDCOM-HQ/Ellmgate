import { generateAuditSigningKey } from "./signing-secret.ts"

export async function testAuditSigningKeyEnc(): Promise<string> {
  const { encrypted } = await generateAuditSigningKey()
  return encrypted
}
