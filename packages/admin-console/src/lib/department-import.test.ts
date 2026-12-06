import { describe, expect, it } from "bun:test"
import { createConsoleFetch } from "#lib/console-fetch.ts"
import { importDepartmentAssignments } from "./department-import.ts"

describe("importDepartmentAssignments", () => {
  it("sends the pasted CSV to POST /api/v1/department-imports as {csv} with the CSRF header", async () => {
    const sent: Array<{ readonly path: string; readonly init: RequestInit }> = []
    const client = createConsoleFetch({
      fetch: async (path, init) => {
        sent.push({ path, init })
        return Response.json({ data: { assigned: 1, skipped: 0 } })
      },
      csrfToken: () => "csrf-departments",
      requestId: () => "0192f1c2-7a4e-7fee-9dcc-bbaa99887766",
    })
    const csv = "email,department_code\nperson@example.com,ENG\n"

    const response = await importDepartmentAssignments(client.fetch, csv)

    expect(response.ok).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.path).toBe("/api/v1/department-imports")
    expect(sent[0]?.init.method).toBe("POST")
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ csv })
    expect(new Headers(sent[0]?.init.headers).get("x-csrf-token")).toBe("csrf-departments")
  })
})
