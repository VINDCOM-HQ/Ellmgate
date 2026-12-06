import type { AllowEntry } from "./scan-allowlist-types"

export const DOC_MENTION_ALLOWLIST: readonly AllowEntry[] = [
  {
    file: ".dockerignore",
    reason: "lists Enterprise paths that image builds leave out; they match nothing in a Community tree",
  },
  { file: "DEVELOPMENT.md", reason: "contributor guide names the Enterprise packages and ee/ layout of the monorepo" },
  {
    file: "packages/admin-console/README.md",
    reason: "package README names the Enterprise seam or crate the package loads",
  },
  {
    file: "packages/ellmgate-engine/README.md",
    reason: "package README names the Enterprise seam or crate the package loads",
  },
  { file: "packages/gateway/README.md", reason: "package README names the Enterprise seam or crate the package loads" },
  {
    file: "packages/platform-core/README.md",
    reason: "package README names the Enterprise seam or crate the package loads",
  },
  {
    file: "packages/web-categories/README.md",
    reason: "names the vendor workflow that refreshes the category data and Enterprise web access packages",
  },
  { file: "packages/webui/README.md", reason: "package README names the Enterprise seam or crate the package loads" },
]
