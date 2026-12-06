import postgres from "postgres"

export namespace LicenceFixture {
  export const MARKER = "conformance-fixture-community-licence"

  export function assertTestDatabase(url: string): void {
    if (!/test/i.test(new URL(url).pathname))
      throw new Error("the licence fixture only writes to a console database whose name contains 'test'")
  }

  export async function seedCommunity(adminUrl: string, tenantId: string): Promise<void> {
    assertTestDatabase(adminUrl)
    const sql = postgres(adminUrl, { max: 1, onnotice: () => undefined })
    try {
      const rows = await sql`
        UPDATE tenant
        SET license_key_enc = ${MARKER}, license_tier = 'community', license_status = 'active'
        WHERE id = ${tenantId}
        RETURNING id
      `
      if (rows.length !== 1) throw new Error("the deployment tenant row was not found for the licence fixture")
    } finally {
      await sql.end()
    }
  }
}
