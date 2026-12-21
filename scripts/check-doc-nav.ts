import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export type NavEntry = { href: string; label: string }

const WEBDOCS_CONTENT = "packages/webdocs/src/content/docs"
const WEBDOCS_SIDEBAR = "packages/webdocs/sidebar.mjs"

export const ROUTE_TO_GUIDE: Readonly<Record<string, readonly string[]>> = {
  "/getting-started": ["admin-console/getting-started"],
  "/": ["admin-console/getting-started", "admin-console/dashboard"],
  "/users": ["admin-console/users-and-roles"],
  "/departments": ["admin-console/departments"],
  "/roles": ["admin-console/users-and-roles"],
  "/identity-provider": ["platform/identity-and-sso"],
  "/policies": ["admin-console/policies"],
  "/sandbox-policies": ["admin-console/sandbox-policies"],
  "/elevated-execution": ["admin-console/elevated-execution"],
  "/models": ["admin-console/models"],
  "/personas": ["admin-console/personas"],
  "/config-lists": ["admin-console/instructions"],
  "/agents-md": ["admin-console/agents-md"],
  "/language-style": ["admin-console/language-and-style"],
  "/commands": ["admin-console/skills-and-commands"],
  "/skills": ["admin-console/skills-and-commands"],
  "/mcp-servers": ["admin-console/mcp-servers"],
  "/integration-access-keys": ["admin-console/integration-access-keys"],
  "/plugins": ["admin-console/plugins"],
  "/declarative-plugins": ["admin-console/plugins"],
  "/bot-hosts": ["admin-console/bot-hosts"],
  "/account/connections": ["platform/bots-and-connected-accounts"],
  "/web-search": ["admin-console/web-search-policy"],
  "/security": ["admin-console/security-scanning"],
  "/advisor": ["admin-console/advisor"],
  "/memory": ["admin-console/memory-and-context"],
  "/usage": ["admin-console/usage-and-limits"],
  "/gateway-ops": ["admin-console/gateway-ops"],
  "/agents": ["admin-console/agents-monitoring"],
  "/observability/sessions": ["admin-console/session-observability"],
  "/observability/explore": ["admin-console/session-observability"],
  "/audit-log": ["admin-console/audit-trail"],
  "/audit-trail": ["admin-console/audit-trail"],
  "/observability/logs": ["admin-console/session-observability"],
  "/observability/alerts": ["admin-console/session-observability"],
  "/evals": ["admin-console/evaluations"],
  "/sessions": ["admin-console/shared-sessions"],
  "/shadow-ai": ["admin-console/shadow-ai"],
  "/device-enrollment": ["admin-console/device-enrollment"],
  "/console-assistant": ["admin-console/config-packs-and-console-assistant"],
  "/config-packs": ["admin-console/config-packs-and-console-assistant"],
  "/releases": ["admin-console/upgrade-notes"],
  "/license": ["platform/licensing-and-activation"],
  "/settings": ["admin-console/settings"],
  "/settings#encryption": ["admin-console/encryption-and-keys", "admin-console/disaster-recovery"],
}

export const SIDEBAR_REQUIRED_PAGES: readonly string[] = [
  "admin-console/integration-access-keys",
  "webui/getting-started",
]

export const HELD_BACK_ROUTES: Readonly<Record<string, string>> = {
  "/wiki": "the Enterprise wiki is coming soon; its guide is held back until release",
}

export function isHeldBack(href: string): boolean {
  return Object.hasOwn(HELD_BACK_ROUTES, routeKey(href))
}

const ENTERPRISE_LABEL = /Enterprise Edition|\*\*Edition:\*\* Enterprise|Enterprise licen[cs]e/

export function parseNavEntries(source: string): NavEntry[] {
  return [...source.matchAll(/href: "([^"]+)",\s*label: "([^"]+)"/g)].map((match) => ({
    href: match[1] ?? "",
    label: match[2] ?? "",
  }))
}

export function parseEnterpriseRoutes(source: string): string[] {
  const block = /ENTERPRISE_NAV_ROUTES[^=]*=\s*\[([\s\S]*?)\]/.exec(source)?.[1] ?? ""
  return [...block.matchAll(/href: "([^"]+)"/g)].map((match) => match[1] ?? "")
}

export function routeKey(href: string): string {
  const path = href.split("?")[0] ?? href
  return path.startsWith("/wiki") ? "/wiki" : path
}

export function guidesFor(href: string): readonly string[] | undefined {
  return ROUTE_TO_GUIDE[href] ?? ROUTE_TO_GUIDE[routeKey(href)]
}

export function isEnterpriseRoute(href: string, enterpriseRoutes: readonly string[]): boolean {
  const path = href.split("?")[0] ?? href
  return enterpriseRoutes.some((route) => path === route || path.startsWith(`${route}/`))
}

export type GuideReader = (guide: string) => string | null

export function findNavFailures(
  entries: readonly NavEntry[],
  enterpriseRoutes: readonly string[],
  readGuide: GuideReader,
  sidebar: string,
): string[] {
  const routeFailures = entries.flatMap(({ href, label }) => {
    if (isHeldBack(href)) return []
    const guides = guidesFor(href)
    if (!guides) return [`${label} (${href}) — no route mapping in check-doc-nav.ts`]
    return guides.flatMap((guide) => {
      const text = readGuide(guide)
      if (text === null) return [`${label} (${href}) — missing guide page ${guide}`]
      if (!sidebar.includes(`"${guide}"`)) return [`${label} (${href}) — ${guide} is not in the webdocs sidebar`]
      if (isEnterpriseRoute(href, enterpriseRoutes) && !ENTERPRISE_LABEL.test(text)) {
        return [`${label} (${href}) — Enterprise route but ${guide} has no Enterprise label`]
      }
      return []
    })
  })
  const sidebarFailures = SIDEBAR_REQUIRED_PAGES.filter((page) => !sidebar.includes(`"${page}"`)).map(
    (page) => `${WEBDOCS_SIDEBAR} is missing the page ${page}`,
  )
  return [...new Set([...routeFailures, ...sidebarFailures])]
}

export function guideReader(root: string): GuideReader {
  const content = join(root, WEBDOCS_CONTENT)
  return (guide) => {
    const candidates = [`${guide}.mdx`, `${guide}.md`, `${guide}/index.mdx`, `${guide}/index.md`].map((name) =>
      join(content, name),
    )
    const path = candidates.find((candidate) => existsSync(candidate))
    return path === undefined ? null : readFileSync(path, "utf8")
  }
}

export function runCli(root: string): number {
  const entries = parseNavEntries(readFileSync(join(root, "packages/admin-console/src/lib/sidebar-nav.ts"), "utf8"))
  const enterpriseRoutes = parseEnterpriseRoutes(
    readFileSync(join(root, "packages/platform-core/src/schemas/license.ts"), "utf8"),
  )
  const sidebar = readFileSync(join(root, WEBDOCS_SIDEBAR), "utf8")
  const failures = findNavFailures(entries, enterpriseRoutes, guideReader(root), sidebar)
  if (failures.length > 0) {
    process.stderr.write("check-doc-nav failed:\n")
    for (const line of failures) process.stderr.write(`  - ${line}\n`)
    return 1
  }
  process.stdout.write(`check-doc-nav: ${entries.length} sidebar routes mapped OK\n`)
  return 0
}

if (import.meta.main) {
  process.exit(runCli(join(import.meta.dir, "..")))
}
