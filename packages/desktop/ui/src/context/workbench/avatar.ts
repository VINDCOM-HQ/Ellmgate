export const AVATAR_COLOR_KEYS = ["pink", "mint", "orange", "purple", "cyan", "lime"] as const

export type AvatarColorKey = (typeof AVATAR_COLOR_KEYS)[number]

export type AvatarColors = { fill: string; ink: string }

const NEUTRAL_AVATAR: AvatarColors = {
  fill: "var(--info-soft)",
  ink: "var(--foreground)",
}

export const isAvatarColorKey = (value: unknown): value is AvatarColorKey =>
  typeof value === "string" && (AVATAR_COLOR_KEYS as readonly string[]).includes(value)

export function getAvatarColors(key?: string): AvatarColors {
  if (!isAvatarColorKey(key)) return NEUTRAL_AVATAR
  return {
    fill: `var(--avatar-background-${key})`,
    ink: `var(--avatar-text-${key})`,
  }
}

const pickFrom = <T>(options: readonly T[], random: () => number): T =>
  options[Math.floor(random() * options.length)] as T

export function chooseAvatarColor(taken: ReadonlySet<string>, random: () => number = Math.random): AvatarColorKey {
  const free = AVATAR_COLOR_KEYS.filter((key) => !taken.has(key))
  return pickFrom(free.length > 0 ? free : AVATAR_COLOR_KEYS, random)
}
