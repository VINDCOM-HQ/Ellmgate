const ENROLLMENT_SCHEME = "ellmgate:"
const ENROLLMENT_HOST = "enroll"
const CLAIMS_KEY = "claimedEnrollmentLinks"
const MAX_CLAIMS = 64

function isEnrollmentClass(raw: string): boolean {
  try {
    const url = new URL(raw.trim())
    return url.protocol.toLowerCase() === ENROLLMENT_SCHEME && url.host.toLowerCase() === ENROLLMENT_HOST
  } catch {
    return false
  }
}

export function splitEnrollmentLinks(urls: readonly string[]): {
  readonly enrollment: readonly string[]
  readonly other: readonly string[]
} {
  return {
    enrollment: urls.filter(isEnrollmentClass),
    other: urls.filter((url) => !isEnrollmentClass(url)),
  }
}

export type ClaimStore = {
  readonly get: (key: string) => Promise<unknown>
  readonly set: (key: string, value: unknown) => Promise<void>
  readonly save: () => Promise<void>
}

async function digest(link: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(link))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

function storedClaims(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

export function createLinkClaims(store: ClaimStore) {
  return {
    isClaimed: async (link: string): Promise<boolean> =>
      storedClaims(await store.get(CLAIMS_KEY).catch(() => null)).includes(await digest(link.trim())),
    claim: async (link: string): Promise<boolean> => {
      const hash = await digest(link.trim())
      const claims = storedClaims(await store.get(CLAIMS_KEY).catch(() => null))
      if (claims.includes(hash)) return false
      await store.set(CLAIMS_KEY, [...claims, hash].slice(-MAX_CLAIMS))
      await store.save()
      return true
    },
  }
}
