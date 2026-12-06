import { siteIcons, type SiteIconName } from "@/lib/site-icons"

const featureGlyphs = {
  cpu: "cpu",
  users: "users",
  shield: "shield",
  scroll: "scroll-text",
  plug: "plug",
  terminal: "terminal",
  wand: "wand-sparkles",
  chart: "chart-no-axes-column",
  lock: "lock",
  fingerprint: "fingerprint-pattern",
  scan: "scan-line",
  "shield-alert": "shield-alert",
  key: "key",
  box: "box",
  eye: "eye",
  beaker: "beaker",
  chat: "message-circle",
} as const satisfies Record<string, SiteIconName>

export type FeatureIconName = keyof typeof featureGlyphs

export function featureIconMarkup(name: FeatureIconName): string {
  return siteIcons[featureGlyphs[name]]
}
