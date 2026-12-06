import { z } from "zod"

export const CATEGORY_IDS = [
  "adult",
  "gambling",
  "social-media",
  "professional-networking",
  "malware",
  "piracy",
  "extremism",
  "drugs",
  "weapons",
] as const

export const CategoryId = z.enum(CATEGORY_IDS)
export type CategoryId = z.infer<typeof CategoryId>

export const THREAT_FEED_CATEGORY = "threat-feed"

export interface CategoryDefinition {
  readonly id: CategoryId
  readonly label: string
  readonly limited: boolean
  readonly help: string
}

export const CATEGORIES: readonly CategoryDefinition[] = Object.freeze([
  {
    id: "adult",
    label: "Adult content",
    limited: false,
    help: "Pornography and sexually explicit sites, including adult dating and NSFW AI companion services.",
  },
  {
    id: "gambling",
    label: "Gambling",
    limited: false,
    help: "Online casinos, sports betting, poker and lottery sites.",
  },
  {
    id: "social-media",
    label: "Social media",
    limited: false,
    help: "Social networks and their media domains. LinkedIn, messaging apps and mail portals are not included.",
  },
  {
    id: "professional-networking",
    label: "Professional networking",
    limited: false,
    help: "Professional networks such as LinkedIn and XING.",
  },
  {
    id: "malware",
    label: "Malware and phishing (baseline)",
    limited: false,
    help: "A bundled baseline of malware, phishing and scam domains. It goes stale between releases; Enterprise threat feeds keep it current.",
  },
  {
    id: "piracy",
    label: "Piracy and torrents",
    limited: true,
    help: "Well-known torrent indexes, warez and pirate streaming sites. Limited coverage.",
  },
  {
    id: "extremism",
    label: "Extremist and hate sites (limited)",
    limited: true,
    help: "Sites run by designated hate and extremist groups. General platforms are not included. Limited coverage.",
  },
  {
    id: "drugs",
    label: "Illegal drug marketplaces (limited)",
    limited: true,
    help: "Darknet market directories and gateways. Harm reduction resources are not included. Limited coverage.",
  },
  {
    id: "weapons",
    label: "Firearms retail (limited)",
    limited: true,
    help: "Online firearm and ammunition retailers and marketplaces. Limited coverage.",
  },
])

export function categoryDefinition(id: CategoryId): CategoryDefinition {
  const found = CATEGORIES.find((category) => category.id === id)
  if (!found) throw new Error(`Unknown category ${id}`)
  return found
}

export function normaliseCategoryId(value: string): CategoryId | null {
  const parsed = CategoryId.safeParse(value.trim().toLowerCase())
  return parsed.success ? parsed.data : null
}

export function normaliseCategoryIds(values: readonly string[]): CategoryId[] {
  const wanted = new Set(values.map(normaliseCategoryId).filter((id): id is CategoryId => id !== null))
  return CATEGORY_IDS.filter((id) => wanted.has(id))
}

export const CategoryInput = z
  .string()
  .max(64)
  .transform((value, context) => {
    const id = normaliseCategoryId(value)
    if (id === null) {
      context.addIssue({ code: "custom", message: `Unknown web category: ${value}` })
      return z.NEVER
    }
    return id
  })

export const CategoryListInput = z
  .array(z.string().max(64))
  .max(64)
  .transform((values) => normaliseCategoryIds(values))
