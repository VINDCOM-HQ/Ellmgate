import { createHash, timingSafeEqual } from "node:crypto"

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest()
}

export function tokenMatches(presented: string | null, expected: string): boolean {
  if (presented === null) return false
  return timingSafeEqual(digest(presented), digest(expected))
}

export function hostAllowed(request: Request, port: number): boolean {
  const host = request.headers.get("host")
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return JSON.parse(await request.text())
  } catch {
    return null
  }
}

export const MISDIRECTED = (): Response => Response.json({ error: "misdirected request" }, { status: 421 })
