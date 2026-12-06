import { beforeEach, describe, expect, mock, test } from "bun:test"

type Logged = { level: string; message: string; context: Record<string, unknown> | undefined }
const logged: Logged[] = []

function record(level: string) {
  return (message: string, context?: Record<string, unknown>) => {
    logged.push({ level, message, context })
  }
}

const storedRow = {
  tenantId: "tenant-1",
  enabled: true,
  host: "smtp.example.test",
  port: 587,
  security: "starttls",
  username: "mailer",
  passwordEnc: "sealed-password",
  fromAddress: "noreply@example.test",
  replyTo: null,
  updatedAt: new Date(0),
}

mock.module("#db", () => ({
  withTenantDbTransaction: async () => storedRow,
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async () => "sealed",
  readTenantField: async () => {
    throw new Error("data key unavailable")
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { debug: record("debug"), info: record("info"), warn: record("warn"), error: record("error") },
}))

const { loadMailTransport } = await import("./mail-settings-store")

beforeEach(() => {
  logged.length = 0
})

describe("loadMailTransport logging", () => {
  test("an unreadable mail password drops the mail, so it is logged at error without the address or password", async () => {
    expect(await loadMailTransport("tenant-1")).toBeNull()
    expect(logged).toEqual([
      {
        level: "error",
        message: "mail server password could not be opened; mail is not sent",
        context: { event: "mail_password_unreadable", tenantId: "tenant-1" },
      },
    ])
  })
})
