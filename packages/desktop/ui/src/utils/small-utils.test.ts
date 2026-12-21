import { describe, expect, test } from "bun:test"
import { agentAccent, agentRoleAccent } from "./agent-accent"
import { tryDecodeBase64 } from "./safe-base64"
import { itemsMatch } from "./list-equality"
import { getRelativeTime } from "./time"

describe("agentAccent", () => {
  test("prefers a custom colour, then the built-in role token", () => {
    expect(agentAccent("build", "#12aB3c")).toBe("#12aB3c")
    expect(agentAccent("Plan")).toBe("var(--agent-plan)")
    expect(agentAccent("custom-agent")).toBeUndefined()
  })

  test("ignores a custom colour that is not a six digit hex colour", () => {
    expect(agentAccent("build", "#123")).toBe("var(--agent-build)")
    expect(agentAccent("build", "red;background:url(x)")).toBe("var(--agent-build)")
    expect(agentAccent("custom-agent", "#123456;color:red")).toBeUndefined()
    expect(agentAccent("custom-agent", null)).toBeUndefined()
  })
})

describe("agentRoleAccent", () => {
  test("maps only the built-in roles to their theme tokens", () => {
    expect(agentRoleAccent("ASK")).toBe("var(--agent-ask)")
    expect(agentRoleAccent("docs")).toBe("var(--agent-docs)")
    expect(agentRoleAccent("reviewer")).toBeUndefined()
  })
})

describe("itemsMatch", () => {
  test("compares arrays element by element", () => {
    const shared = [1, 2]
    expect(itemsMatch(shared, shared)).toBe(true)
    expect(itemsMatch([1, 2], [1, 2])).toBe(true)
    expect(itemsMatch([1, 2], [2, 1])).toBe(false)
    expect(itemsMatch([1], [1, 2])).toBe(false)
    expect(itemsMatch(undefined, [1])).toBe(false)
    expect(itemsMatch(undefined, undefined)).toBe(true)
  })
})

describe("tryDecodeBase64", () => {
  test("decodes url-safe base64 and swallows bad input", () => {
    expect(tryDecodeBase64(btoa("hello"))).toBe("hello")
    expect(tryDecodeBase64(undefined)).toBeUndefined()
    expect(tryDecodeBase64("%%%")).toBeUndefined()
  })
})

describe("getRelativeTime", () => {
  const now = Date.parse("2026-01-10T12:00:00Z")
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()

  test("buckets elapsed time into the largest whole unit", () => {
    expect(getRelativeTime(ago(59), now)).toBe("Just now")
    expect(getRelativeTime(ago(60), now)).toBe("1m ago")
    expect(getRelativeTime(ago(3599), now)).toBe("59m ago")
    expect(getRelativeTime(ago(7200), now)).toBe("2h ago")
    expect(getRelativeTime(ago(86_400 * 3 + 5), now)).toBe("3d ago")
  })

  test("future and invalid dates read as just now", () => {
    expect(getRelativeTime(ago(-500), now)).toBe("Just now")
    expect(getRelativeTime("not a date", now)).toBe("Just now")
  })
})
