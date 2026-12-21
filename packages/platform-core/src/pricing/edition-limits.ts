export const COMMUNITY_EDITION_LIMITS = {
  models: 3,
  customPersonas: 2,
  policies: 5,
} as const

export type EditionLimitKey = keyof typeof COMMUNITY_EDITION_LIMITS

export function communityLimitsSummary(): string {
  const { models, customPersonas, policies } = COMMUNITY_EDITION_LIMITS
  return `up to ${models} models, the built-in personas plus ${customPersonas} custom personas, and up to ${policies} policies`
}

export function communityLimitsSentence(): string {
  return `Community includes ${communityLimitsSummary()}. Enterprise has no limit on any of them.`
}
