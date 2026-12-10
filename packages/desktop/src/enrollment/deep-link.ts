const ENROLLMENT_SCHEME = "ellmgate:"
const ENROLLMENT_HOST = "enroll"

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
