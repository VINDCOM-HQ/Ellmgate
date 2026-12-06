import type { ConsoleFetch } from "#lib/console-fetch.ts"

export function importDepartmentAssignments(send: ConsoleFetch, csv: string): Promise<Response> {
  return send("/api/v1/department-imports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ csv }),
  })
}
