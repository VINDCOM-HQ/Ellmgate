import { createHash } from "node:crypto"

const MAX_USERNAME_CHARS = 1024

export function attemptedUsernameHash(username: string): string {
  const normalised = username.slice(0, MAX_USERNAME_CHARS).trim().toLowerCase()
  return createHash("sha256").update(normalised, "utf8").digest("hex")
}
