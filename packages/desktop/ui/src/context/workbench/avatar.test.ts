import { describe, expect, test } from "bun:test"
import { AVATAR_COLOR_KEYS, chooseAvatarColor, getAvatarColors, isAvatarColorKey } from "./avatar"

describe("avatar colours", () => {
  test("maps known keys to avatar variables", () => {
    expect(getAvatarColors("mint")).toEqual({
      fill: "var(--avatar-background-mint)",
      ink: "var(--avatar-text-mint)",
    })
  })

  test("falls back to neutral role colours", () => {
    expect(getAvatarColors()).toEqual({ fill: "var(--info-soft)", ink: "var(--foreground)" })
    expect(getAvatarColors("teal")).toEqual(getAvatarColors())
  })

  test("recognises only palette keys", () => {
    expect(isAvatarColorKey("pink")).toBe(true)
    expect(isAvatarColorKey("blue")).toBe(false)
    expect(isAvatarColorKey(3)).toBe(false)
  })

  test("chooses an untaken colour", () => {
    const taken = new Set<string>(AVATAR_COLOR_KEYS.filter((key) => key !== "cyan"))
    expect(chooseAvatarColor(taken, () => 0.99)).toBe("cyan")
  })

  test("reuses the palette once every colour is taken", () => {
    expect(chooseAvatarColor(new Set<string>(AVATAR_COLOR_KEYS), () => 0)).toBe("pink")
  })
})
