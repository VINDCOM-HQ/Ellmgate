import type { KeepEntry } from "./hivemind-absence-keep"

export const PUBLIC_DOCS_KEEP: readonly KeepEntry[] = [
  [
    "packages/platform-core/src/pricing/ellmgate-pricing.ts",
    "doc",
    "public pricing catalogue and FAQ identify the wiki as an Enterprise offering",
  ],
  ["packages/platform-core/src/pricing/ellmgate-pricing.test.ts", "doc", "public pricing FAQ"],
  [
    "packages/website/src/data/features.ts",
    "doc",
    "public feature comparison describes the wiki in the Enterprise edition",
  ],
  [
    "packages/webdocs/src/content/docs/webui/chat.mdx",
    "doc",
    "public docs page announces the Enterprise HiveMind Wiki as coming soon",
  ],
]
