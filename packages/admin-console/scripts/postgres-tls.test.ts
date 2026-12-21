import { describe, expect, it } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { postgresTlsOptions } from "@vindcom/admin-console-core/postgres-tls"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { createCertificateAuthority } from "@vindcom/platform-core/testing/test-pki"

describe("Postgres client TLS options", () => {
  it("preserves the existing local connection options when no database CA is configured", () => {
    expect(postgresTlsOptions("postgresql://localhost/test", "", { ELLMGATE_ENV: "development" })).toEqual({})
  })

  it.each(["sslmode=disable", "sslmode=prefer", "sslmode=require", "sslmode=verify-full&sslmode=allow", "ssl=false"])(
    "refuses a configured database TLS downgrade with %s",
    (query) => {
      expect(() => postgresTlsOptions(`postgresql://localhost/test?${query}`, "/unused/ca.pem")).toThrow("verify-full")
    },
  )

  it("uses the supplied CA and enables full hostname verification", async () => {
    const scratch = createScratchDirSync("postgres-tls-options")
    try {
      const ca = await createCertificateAuthority("Postgres fixture CA")
      const path = join(scratch.path, "ca.pem")
      writeFileSync(path, ca.certPem)
      expect(postgresTlsOptions("postgresql://postgres:5432/main?sslmode=verify-full", path).ssl).toMatchObject({
        servername: "postgres",
        ca: Buffer.from(ca.certPem),
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
      })
      writeFileSync(path, "invalid PEM fixture")
      expect(() => postgresTlsOptions("postgresql://postgres/main", path)).toThrow("readable PEM certificate bundle")
    } finally {
      removeScratchDirSync(scratch)
    }
  })

  it.each(["sslrootcert", "ssl-root-cert", "ssl-ca"])("rejects an alternate URL CA source in %s", (param) => {
    expect(() => postgresTlsOptions(`postgresql://postgres/main?${param}=/other.pem`, "/unused/ca.pem")).toThrow(
      "Configure the Console database CA with POSTGRES_TLS_CA_FILE",
    )
  })
})
