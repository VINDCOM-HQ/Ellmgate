import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const EXISTING_ID = "b0000000-0000-1000-8000-000000000002"
const RACE_WINNER_ID = "c0000000-0000-1000-8000-000000000003"

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

let existingRows: Array<Record<string, unknown>>
let conflictTarget: unknown
let lookups: unknown[]

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
}))

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (condition: unknown) => {
          lookups.push(condition)
          return { limit: () => Promise.resolve(existingRows) }
        },
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: (args: { target: unknown }) => {
          conflictTarget = args.target
          return {
            returning: () => Promise.resolve([{ id: RACE_WINNER_ID, enabled: true }]),
          }
        },
      }),
    }),
  }),
}))

const { resolveUserId } = await import("./chat-utils")

const CONSOLE_USER = "d0000000-0000-1000-8000-000000000004"

describe("resolveUserId", () => {
  beforeEach(() => {
    existingRows = []
    conflictTarget = undefined
    lookups = []
  })

  it("refuses a caller whose subject space is unknown, without looking anyone up or provisioning", async () => {
    existingRows = [{ id: EXISTING_ID, enabled: true }]
    const attempt = resolveUserId({ tenantId: TENANT, userId: CONSOLE_USER, email: "a@corp.example" } as never)
    await expect(attempt).rejects.toMatchObject({ status: 401 })
    expect(lookups).toEqual([])
    expect(conflictTarget).toBeUndefined()
  })

  it("never provisions a row for a console-issued subject that has no console user", async () => {
    const attempt = resolveUserId({
      tenantId: TENANT,
      userId: CONSOLE_USER,
      subjectSpace: "console",
      email: "a@corp.example",
    } as never)
    await expect(attempt).rejects.toMatchObject({ status: 401 })
    expect(conflictTarget).toBeUndefined()
  })

  it("refuses a console subject that is not a console user id without querying", async () => {
    const attempt = resolveUserId({
      tenantId: TENANT,
      userId: "local:owner@example.com",
      subjectSpace: "console",
      email: "a@corp.example",
    } as never)
    await expect(attempt).rejects.toMatchObject({ status: 401 })
    expect(lookups).toEqual([])
  })

  it("returns the existing user's id without inserting when one is already found", async () => {
    existingRows = [{ id: EXISTING_ID, enabled: true }]
    const id = await resolveUserId({
      tenantId: TENANT,
      userId: "oidc-subject-1",
      subjectSpace: "idp",
      email: "a@corp.example",
    } as never)
    expect(id).toBe(EXISTING_ID)
    expect(conflictTarget).toBeUndefined()
  })

  it("falls back to the row a concurrent request already inserted instead of erroring", async () => {
    existingRows = []
    const id = await resolveUserId({
      tenantId: TENANT,
      userId: "oidc-subject-2",
      subjectSpace: "idp",
      email: "b@corp.example",
    } as never)
    expect(id).toBe(RACE_WINNER_ID)
    expect(conflictTarget).toBeDefined()
  })

  it("refuses to sign in as a service principal identity", async () => {
    existingRows = [{ id: EXISTING_ID, enabled: true }]
    const attempt = resolveUserId({ tenantId: TENANT, userId: "service:evaluations", email: "x@corp.example" } as never)
    await expect(attempt).rejects.toMatchObject({ status: 403 })
    expect(conflictTarget).toBeUndefined()
  })
})
