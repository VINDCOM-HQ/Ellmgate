export namespace UpnMismatch {
  export function detect(hostname: string, email: string, displayName: string): boolean {
    const hostnameNorm = hostname.toLowerCase()
    const tokens = extractTokens(email, displayName)

    if (tokens.length === 0) return false

    return !tokens.some((token) => hostnameNorm.includes(token))
  }

  function extractTokens(email: string, displayName: string): string[] {
    const tokens = new Set<string>()

    const atIndex = email.indexOf("@")
    if (atIndex > 0) {
      const localPart = email.slice(0, atIndex).toLowerCase()
      for (const part of localPart.split(/[.\-_]/)) {
        if (part.length >= 3) {
          tokens.add(part)
        }
      }
    }

    if (displayName) {
      for (const part of displayName.toLowerCase().split(/\s+/)) {
        if (part.length >= 3) {
          tokens.add(part)
        }
      }
    }

    return Array.from(tokens)
  }
}
