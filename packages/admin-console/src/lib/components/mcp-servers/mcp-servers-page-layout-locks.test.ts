import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const componentDir = dirname(fileURLToPath(import.meta.url))

const list = readFileSync(join(componentDir, "McpServerList.svelte"), "utf8")
const access = readFileSync(join(componentDir, "McpServerAccess.svelte"), "utf8")
const page = readFileSync(join(componentDir, "../../../routes/mcp-servers/+page.svelte"), "utf8")
const sheet = readFileSync(join(componentDir, "../Sheet.svelte"), "utf8")

const BADGE_CLASSES = /class="badge[^"]*"/g

function toolsCell(): string {
  const start = list.indexOf('<td class="p-0" data-testid="mcp-server-tools-cell">')
  expect(start).toBeGreaterThan(-1)
  const end = list.indexOf("</td>", start)
  expect(end).toBeGreaterThan(start)
  return list.slice(start, end)
}

function toolRow(): string {
  const start = access.indexOf("{#each liveTools as tool (tool.id)}")
  expect(start).toBeGreaterThan(-1)
  const end = access.indexOf("{:else}", start)
  expect(end).toBeGreaterThan(start)
  return access.slice(start, end)
}

function toolControls(): string {
  const row = toolRow()
  const marker = row.indexOf('data-testid="mcp-tool-controls"')
  expect(marker).toBeGreaterThan(-1)
  const start = row.lastIndexOf("<div", marker)
  expect(start).toBeGreaterThan(-1)
  return row.slice(start)
}

function toolAccessControls(): string {
  const controls = toolControls()
  const start = controls.indexOf('data-testid="mcp-tool-access-controls"')
  const end = controls.indexOf('data-testid="mcp-tool-review-controls"')
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return controls.slice(start, end)
}

function toolReviewControls(): string {
  const controls = toolControls()
  const marker = controls.indexOf('data-testid="mcp-tool-review-controls"')
  expect(marker).toBeGreaterThan(-1)
  const start = controls.lastIndexOf("<div", marker)
  expect(start).toBeGreaterThan(-1)
  return controls.slice(start)
}

function controlsLegend(): string {
  const start = access.indexOf('data-testid="mcp-tool-controls-legend"')
  expect(start).toBeGreaterThan(-1)
  const end = access.indexOf('data-testid="mcp-tool-list"', start)
  expect(end).toBeGreaterThan(start)
  return access.slice(start, end)
}

function pageHeader(): string {
  const start = page.indexOf("MCP Servers</h1>")
  const end = page.indexOf('<div class="flex items-center gap-2">', start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return page.slice(start, end)
}

describe("the configured-servers list — what an administrator can reach without scrolling sideways", () => {
  it("has no Credentials column to contradict the Authentication column beside it", () => {
    expect(list).not.toContain("<th>Credentials</th>")
    expect(list).not.toContain("countCredentials")
    expect(list).not.toContain("hasTenantCredential")
  })

  it("keeps what the deployment actually holds, on the Authentication cell that can tell the truth", () => {
    expect(list).toContain("describeMcpServerAuthentication(server)")
    expect(list).toContain("{authentication.label}")
    expect(list).toContain("{authentication.detail}")
    expect(list).toContain("authentication.needsAttention")
  })

  it("carries five columns, so the row actions fit a normal window", () => {
    expect(list.match(/<th[\s>]/g) ?? []).toHaveLength(5)
    expect(list).toContain("colspan={5}")
    expect(list).toContain("columns={5}")
  })

  it("folds the endpoint under the server name rather than spending a column on it", () => {
    expect(list).not.toContain("<th>URL</th>")
    expect(list).toContain("truncate font-mono")
    expect(list).toContain("title={serverEndpoint(server)}")
  })

  it("never lets a badge break across lines inside a cell", () => {
    const badges = list.match(BADGE_CLASSES) ?? []
    expect(badges.length).toBeGreaterThanOrEqual(4)
    for (const badge of badges) expect(badge).toContain("whitespace-nowrap")
  })

  it("asks the shared helper for the Tools cell, so one server never states two contradictory things", () => {
    expect(list).toContain("describeMcpToolsColumn({")
    expect(list).not.toContain("describeMcpDiscoveryHealth(")
    expect(list).not.toContain("describeMcpToolInventory(")
  })

  it("names the one action that is safe to reduce to an icon, and labels it for a screen reader", () => {
    expect(list).toContain('aria-label="Refresh now"')
    expect(list).toContain("Tools and access")
    expect(list).toContain(">Delete<")
  })

  it("sends the tool count where the tools are, because the count is what an administrator reacts to", () => {
    const cell = toolsCell()
    expect(cell).toContain("toolBadges.some((badge) => badge.opensToolAccess)")
    expect(cell).toContain("onOpenAccess(server)")
    expect(cell).toContain("<button")
  })

  it("gives the whole cell to the click, so aiming at a pill is never what stands between the two", () => {
    const cell = toolsCell()
    const button = cell.slice(cell.indexOf("<button"), cell.indexOf(">", cell.indexOf('class="flex w-full')))
    expect(button).toContain("w-full")
    expect(button).toContain("px-5 py-4")
    expect(cell).toContain('<td class="p-0"')
    expect(cell.match(/<button/g) ?? []).toHaveLength(1)
  })

  it("keeps a badge that stands for no list inert, so no click lands on an empty panel", () => {
    const cell = toolsCell()
    const inert = cell.slice(cell.indexOf("{:else}"))
    expect(inert).toContain("<span")
    expect(inert).not.toContain("<button")
    expect(inert).not.toContain("onOpenAccess(")
  })

  it("leaves the row's own click on the server's form, so the two destinations stay distinct", () => {
    expect(list).toContain("onclick={() => onEdit(server)}")
    expect(toolsCell()).not.toContain("onEdit(")
  })

  it("stops the tool count from also firing the row underneath it", () => {
    expect(toolsCell()).toContain("e.stopPropagation()")
  })

  it("reaches the tools from the keyboard, because a table row never has been reachable", () => {
    expect(toolsCell()).toMatch(/<button[^>]*\n?[^>]*type="button"/)
  })

  it("keeps the row action that was always there, so nobody loses the route they already knew", () => {
    expect(list).toContain("onOpenAccess(server) }}")
    expect(list.match(/onOpenAccess\(server\)/g) ?? []).toHaveLength(2)
  })

  it("never puts a destructive action in the cell an administrator now clicks by habit", () => {
    expect(toolsCell()).not.toContain("onDelete(")
  })

  it("scrolls a wide table inside its own container, never the page body", () => {
    expect(list).toContain('<div class="overflow-x-auto">')
  })

  it("dresses the row in semantic tokens and shared classes, never a raw colour or a palette shade", () => {
    expect(list).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(list).not.toMatch(/\b(rgb|hsl)a?\(/)
    expect(list).not.toMatch(
      /\b(?:text|bg|border)-(?:amber|red|green|emerald|blue|slate|gray|zinc|cyan|purple)-\d{2,3}\b/,
    )
  })
})

describe("the page header — one description, written for an administrator", () => {
  it("carries exactly one description above the tabs", () => {
    expect(pageHeader().match(/<p[\s>]/g) ?? []).toHaveLength(1)
  })

  it("names no environment variable and no runtime flag in the page description", () => {
    expect(pageHeader()).not.toContain("GATEWAY_")
    expect(pageHeader()).not.toContain("stream:false")
  })

  it("does not define the page by what it is not", () => {
    expect(page).not.toContain("Not a connector sandbox")
    expect(page).not.toContain("raw tool log explorer")
  })

  it("keeps the allowlist governance note on the allowlist tab, where it belongs", () => {
    const statusLine = page.indexOf('data-testid="mcp-servers-allowlist-status"')
    expect(statusLine).toBeGreaterThan(page.indexOf('activeTab === "allowlist"'))
    expect(page.match(/GATEWAY_ADMIN_GOVERNANCE_COPY\.mcpAllowlist/g) ?? []).toHaveLength(1)
  })
})

describe("the tools and access sheet — it has to fit the window it opens in", () => {
  it("never parks the panel outside the viewport while it opens", () => {
    expect(sheet).not.toContain("translateX")
    const travel = sheet.match(/SHEET_TRAVEL_PX = (\d+)/)
    expect(travel).not.toBeNull()
    expect(Number(travel?.[1])).toBeLessThanOrEqual(8)
    expect(sheet).toContain("transform: translateY(${(1 - t) * travel}px); opacity: ${t}")
  })

  it("stands still for anyone who asked for less motion", () => {
    expect(sheet).toContain("prefers-reduced-motion: reduce")
    expect(sheet).toContain("prefersReducedMotion()")
  })

  it("keeps the panel inside the window at every width", () => {
    expect(sheet).toContain("w-[calc(100vw_-_2_*_var(--app-inset))]")
  })

  it("lets the principal field take the whole line when the window is narrow", () => {
    expect(access).toContain('class="w-full min-w-0 sm:w-64"')
    expect(access).not.toContain("min-w-[260px]")
  })

  it("wraps long tool names and simulation results rather than pushing them off the edge", () => {
    expect(access).toContain("font-mono text-xs break-all")
    expect(access).toContain("space-y-1 break-words")
  })

  it("opens wide enough for a catalogue, and the width it asks for exists", () => {
    expect(access).toContain("max-w-6xl")
    expect(access).not.toContain("<Sheet")
    expect(sheet).toContain('"3xl": "max-w-3xl"')
  })
})

describe("the per-tool controls — the reason the panel exists", () => {
  it("puts the access and review controls in the tool's own block, not in a column past the edge", () => {
    expect(access).not.toContain("<th>Access</th>")
    expect(access).not.toContain("<th>Review</th>")
    expect(access).not.toContain("<table")
    const controls = toolControls()
    expect(controls).toContain("MCP_TOOL_ACCESS_CHOICES")
    expect(controls).toContain("setToolEffect(tool.id, choice.value)")
    expect(controls).toContain("describeMcpToolReviewActions(tool.approvalState)")
  })

  it("holds the controls at their own width and lets the tool's name give way instead", () => {
    const row = toolRow()
    expect(row).toContain("min-w-0 flex-1")
    expect(toolControls()).toContain("shrink-0")
    expect(row).toContain("md:flex-row")
  })

  it("stacks the controls under the tool on a narrow window rather than scrolling sideways", () => {
    const row = toolRow()
    expect(row).toContain("flex flex-col")
    expect(access).not.toContain("overflow-x-auto")
  })

  it("clamps a long description through the shared helper, which is what crowded the row out", () => {
    expect(access).toContain("describeMcpToolDescription(tool.description)")
    expect(access).toContain("title={description.full}")
    expect(access).not.toContain("{tool.description}")
  })

  it("marks the chosen access on the control itself, for anyone reading it with a screen reader", () => {
    expect(toolControls()).toContain("aria-pressed={effect === choice.value}")
    expect(access).toContain("aria-pressed={serverEffect === choice.value}")
  })
})

describe("opening the panel — it either opens or it says why", () => {
  it("never leaves a click on the tool count doing nothing at all", () => {
    expect(page).toContain("function handleOpenAccess(server: McpServer)")
    expect(page).toContain("onOpenAccess={handleOpenAccess}")
    expect(page).not.toContain("void accessRef?.open(server)")
    const handler = page.slice(
      page.indexOf("function handleOpenAccess"),
      page.indexOf("</script>", page.indexOf("function handleOpenAccess")),
    )
    expect(handler).toContain("void goto(`/mcp-servers/${encodeURIComponent(server.id)}/access`)")
  })
})

describe("the state badge — it has to say what a client actually gets", () => {
  it("resolves the badge from the access decision and the approval state together, never the state alone", () => {
    const row = toolRow()
    expect(row).toContain("describeMcpToolRowState({")
    expect(row).toContain("approvalState: tool.approvalState")
    expect(row).toContain("toolEffect: effect")
    expect(row).toContain("serverEffect,")
    expect(access).not.toContain("describeMcpToolState(tool.approvalState)")
  })

  it("reads the choice in front of the administrator, so picking Deny changes the row before any save", () => {
    const row = toolRow()
    expect(row).toContain('{@const effect = toolEffects[tool.id] ?? "inherit"}')
    expect(row.indexOf("{@const effect = toolEffects[tool.id]")).toBeLessThan(row.indexOf("describeMcpToolRowState({"))
  })

  it("keeps the saved decision beside the chosen one, so an unsaved choice can never look saved", () => {
    const row = toolRow()
    expect(row).toContain('savedToolEffect: savedToolEffects[tool.id] ?? "inherit"')
    expect(row).toContain("savedServerEffect,")
    expect(access).toContain("{#if rowState.unsaved}")
    expect(access).toContain('data-testid="mcp-tool-unsaved-state"')
    expect(access).toContain("{rowState.unsaved.label}")
  })

  it("records what was saved when the grants land, so the comparison is against the server and not a guess", () => {
    const loader = access.slice(
      access.indexOf("async function loadGrants"),
      access.indexOf("async function loadSimulateOptions"),
    )
    expect(loader).toContain("savedServerEffect = serverEffect")
    expect(loader).toContain("savedToolEffects = { ...toolEffects }")
  })

  it("renders the outcome badge and keeps the approval state on a badge of its own", () => {
    expect(access).toContain('data-testid="mcp-tool-offer-state"')
    expect(access).toContain("{rowState.offer.label}")
    expect(access).toContain("{#if rowState.definition}")
    expect(access).toContain('data-testid="mcp-tool-definition-state"')
    expect(access).toContain("{rowState.definition.label}")
  })

  it("owns up to the counts including choices that are not saved yet", () => {
    expect(access).toContain("mcpAccessSelectionIsUnsaved({")
    expect(access).toContain('data-testid="mcp-access-unsaved-note"')
    expect(access).toContain("{summary.denied} access denied")
  })
})

describe("Deny and Block — two mechanisms that must not read as one", () => {
  it("splits the row's controls into an access group and a review group, each labelled", () => {
    expect(toolAccessControls()).toContain("Access")
    expect(toolAccessControls()).toContain("MCP_TOOL_ACCESS_CHOICES")
    expect(toolReviewControls()).toContain("Definition review")
    expect(toolReviewControls()).toContain("describeMcpToolReviewActions(tool.approvalState)")
  })

  it("keeps the review group out of the access group, so the two are never one strip of pills", () => {
    expect(toolAccessControls()).not.toContain("describeMcpToolReviewActions")
    expect(toolReviewControls()).not.toContain("MCP_TOOL_ACCESS_CHOICES")
  })

  it("draws a line between the two groups rather than letting them run together", () => {
    expect(toolReviewControls()).toContain("border-t border-[var(--ellmgate-border)]")
  })

  it("explains both mechanisms once, above the list, and says what each one decides", () => {
    const legend = controlsLegend()
    expect(legend).toContain("Follows server, Allow access, Deny access")
    expect(legend).toContain("Accept definition, Block tool")
    expect(legend).toContain("who may call")
    expect(legend).toContain("whether the tool exists")
    expect(legend).toContain("Save access")
    expect(legend).toContain("refresh will not undo it")
  })

  it("dresses the access panel in semantic tokens and shared classes only", () => {
    expect(access).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(access).not.toMatch(/\b(rgb|hsl)a?\(/)
    expect(access).not.toMatch(
      /\b(?:text|bg|border)-(?:amber|red|green|emerald|blue|slate|gray|zinc|cyan|purple)-\d{2,3}\b/,
    )
  })

  it("never asks a browser modal to carry a governance decision", () => {
    for (const modal of ["window.confirm", "window.alert", "window.prompt"]) expect(access).not.toContain(modal)
    expect(access).toContain("confirmDialog({")
  })

  it("sends every mutating request of the panel through consoleFetch, which adds the CSRF token", () => {
    const calls = access
      .split("consoleFetch(")
      .slice(1)
      .map((tail) => tail.slice(0, tail.indexOf("})") + 2))
      .filter((call) => ["POST", "PUT", "PATCH", "DELETE"].some((method) => call.includes(`method: "${method}"`)))
    expect(calls.length).toBeGreaterThanOrEqual(4)
    for (const call of calls) expect(call).toContain("jsonHeaders()")
    expect(access).not.toContain("x-csrf-token")
  })
})
