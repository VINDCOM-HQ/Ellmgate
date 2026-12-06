import * as vscode from "vscode"
import {
  effectiveState,
  inventorySummary,
  isAuthorisable,
  stateLabel,
  unreachableInventory,
  waitingInventory,
  type McpGate,
  type McpInventory,
  type McpState,
  type McpTone,
} from "./inventory"
import { gateLabel, severityPresentation, statePresentation, toneColor } from "./presentation"
import { launchNotice, type McpAuthorisationOutcome } from "./authorisation"
import { isRevocable, revocationConfirmation, revokedNotice, type McpRevocationOutcome } from "./revocation"
import {
  rootNodes,
  serverChildren,
  type McpActionNode,
  type McpNode,
  type McpServerNode,
  type McpToolNode,
} from "./tree-model"

export interface McpTreeHost {
  fetchInventory(): Promise<McpInventory>
  beginAuthorisation(name: string): Promise<McpAuthorisationOutcome>
  revokeCredential(name: string): Promise<McpRevocationOutcome>
}

export const MCP_VIEW_ID = "ellmgate.mcpView"

const POLL_INTERVAL_MS = 60_000
const AUTHORISE_RECHECK_MS = 20_000
const AUTHORISE_MESSAGE =
  "Authorise opens this server's own sign-in page in your browser. The link is issued on demand, works once, and expires ten minutes later; use Authorise again for a new one."
const BROWSER_REFUSED_MESSAGE =
  "VS Code could not open a browser, so the sign-in page was not shown. Check your default browser, then use Authorise again."
const REVOKE_MESSAGE =
  "Revoke sign-in deletes the credential Ellmgate holds for your account. Every client you use loses access until you sign in again."

export class McpTreeProvider implements vscode.TreeDataProvider<McpNode>, vscode.Disposable {
  private _inventory: McpInventory = waitingInventory()
  private _view: vscode.TreeView<McpNode> | undefined
  private _timer: ReturnType<typeof setInterval> | undefined
  private _recheck: ReturnType<typeof setTimeout> | undefined
  private _disposed = false
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>()

  readonly onDidChangeTreeData = this._onDidChangeTreeData.event

  constructor(private readonly host: McpTreeHost) {}

  register(): vscode.Disposable[] {
    this._view = vscode.window.createTreeView(MCP_VIEW_ID, { treeDataProvider: this, showCollapseAll: true })
    this._timer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS)
    return [
      this._view,
      this._view.onDidChangeVisibility((event) => {
        if (event.visible) void this.refresh()
      }),
      vscode.commands.registerCommand("ellmgate.mcp.refresh", () => this.refresh()),
      vscode.commands.registerCommand("ellmgate.mcp.authorize", (node?: McpNode) => this.authorise(node)),
      vscode.commands.registerCommand("ellmgate.mcp.revokeCredential", (node?: McpNode) => this.revoke(node)),
    ]
  }

  async refresh(): Promise<void> {
    if (this._disposed) return
    const inventory = await this.host.fetchInventory().catch(() => unreachableInventory())
    if (this._disposed) return
    this.apply(inventory)
  }

  markUnreachable(): void {
    this.apply(unreachableInventory())
  }

  getTreeItem(node: McpNode): vscode.TreeItem {
    switch (node.kind) {
      case "banner":
        return bannerItem(node.id, node.text, node.tone)
      case "server":
        return serverItem(node)
      case "tool":
        return toolItem(node)
      case "note":
        return noteItem(node.id, node.text, node.tone)
      case "action":
        return actionItem(node)
    }
  }

  getChildren(node?: McpNode): McpNode[] {
    if (!node) return rootNodes(this._inventory)
    if (node.kind === "server") return serverChildren(this._inventory, node.name)
    return []
  }

  private apply(inventory: McpInventory): void {
    if (this._disposed) return
    this._inventory = inventory
    if (this._view) {
      this._view.description = inventorySummary(inventory)
      this._view.badge = badgeFor(inventory)
    }
    this._onDidChangeTreeData.fire()
  }

  private serverNameOf(node: McpNode | undefined): string | undefined {
    if (!node) return undefined
    if (node.kind === "server") return node.name
    if (node.kind === "action") return node.server
    return undefined
  }

  private async authorise(node: McpNode | undefined): Promise<void> {
    const name = this.serverNameOf(node)
    if (!name) return
    const outcome = await this.host.beginAuthorisation(name)
    if (!outcome.ok) {
      void vscode.window.showWarningMessage(`${name}: ${outcome.refusal.message}`)
      await this.refresh()
      return
    }
    const opened = await vscode.env.openExternal(vscode.Uri.parse(outcome.grant.launchUrl))
    if (!opened) {
      void vscode.window.showWarningMessage(`${name}: ${BROWSER_REFUSED_MESSAGE}`)
      return
    }
    void vscode.window.showInformationMessage(`${name}: ${launchNotice(outcome.grant, Date.now())}`)
    this.scheduleRecheck()
  }

  private scheduleRecheck(): void {
    if (this._recheck) clearTimeout(this._recheck)
    this._recheck = setTimeout(() => void this.refresh(), AUTHORISE_RECHECK_MS)
  }

  private async revoke(node: McpNode | undefined): Promise<void> {
    const name = this.serverNameOf(node)
    if (!name) return
    const confirmation = revocationConfirmation(name)
    const choice = await vscode.window.showWarningMessage(confirmation.message, { modal: true }, confirmation.confirm)
    if (choice !== confirmation.confirm) return

    const outcome = await this.host.revokeCredential(name)
    if (!outcome.ok) {
      void vscode.window.showWarningMessage(`${name}: ${outcome.refusal.message}`)
    } else {
      void vscode.window.showInformationMessage(revokedNotice(outcome.revocation))
    }
    await this.refresh()
  }

  dispose(): void {
    this._disposed = true
    if (this._timer) clearInterval(this._timer)
    if (this._recheck) clearTimeout(this._recheck)
    this._timer = undefined
    this._recheck = undefined
    this._onDidChangeTreeData.dispose()
  }
}

function badgeFor(inventory: McpInventory): vscode.ViewBadge | undefined {
  const pending = inventory.servers.filter((server) => effectiveState(inventory, server) === "needsAuth").length
  if (pending === 0) return undefined
  const noun = pending === 1 ? "server needs" : "servers need"
  return { value: pending, tooltip: `${pending} MCP ${noun} authorisation` }
}

function contextValueFor(state: McpState): string {
  return `ellmgate.mcpServer.${state}`
}

function serverItem(node: McpServerNode): vscode.TreeItem {
  const presentation = statePresentation(node.state)
  const item = new vscode.TreeItem(node.name, collapsibleFor(node))
  item.id = node.id
  item.description = `${stateLabel(node.state)} · ${node.measure}`
  item.iconPath = themeIcon(presentation.icon, presentation.color)
  item.contextValue = contextValueFor(node.state)
  item.accessibilityInformation = { label: `MCP server ${node.name}, ${stateLabel(node.state)}, ${node.measure}` }
  const tooltip = new vscode.MarkdownString()
  tooltip.appendMarkdown(`**${node.name}** · ${stateLabel(node.state)}\n\n${presentation.explanation}`)
  if (isAuthorisable(node.state)) tooltip.appendMarkdown(`\n\n${AUTHORISE_MESSAGE}`)
  if (isRevocable(node.state)) tooltip.appendMarkdown(`\n\n${REVOKE_MESSAGE}`)
  item.tooltip = tooltip
  return item
}

function collapsibleFor(node: McpServerNode): vscode.TreeItemCollapsibleState {
  if (!node.expandable) return vscode.TreeItemCollapsibleState.None
  return node.defaultExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
}

function toolItem(node: McpToolNode): vscode.TreeItem {
  const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.None)
  item.id = node.id
  const presentation = node.severity ? severityPresentation(node.severity) : undefined
  const parts = [presentation?.label ?? "severity unreported", gateOf(node.gate)].filter((part) => part.length > 0)
  item.description = parts.join(" · ")
  item.iconPath = themeIcon(
    presentation?.icon ?? "circle-small",
    presentation ? toneColor(presentation.tone) : undefined,
  )
  item.contextValue = "ellmgate.mcpTool"
  item.tooltip = new vscode.MarkdownString(`\`${node.wireName}\`\n\n${parts.join(" · ")}`)
  return item
}

function gateOf(gate: McpGate | undefined): string {
  return gate ? gateLabel(gate) : ""
}

function noteItem(id: string, text: string, tone: McpTone): vscode.TreeItem {
  const item = new vscode.TreeItem(text, vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.iconPath = themeIcon("info", toneColor(tone))
  item.contextValue = "ellmgate.mcpNote"
  item.tooltip = text
  return item
}

function bannerItem(id: string, text: string, tone: McpTone): vscode.TreeItem {
  const item = new vscode.TreeItem(text, vscode.TreeItemCollapsibleState.None)
  item.id = id
  item.iconPath = themeIcon(tone === "progress" ? "loading~spin" : "warning", toneColor(tone))
  item.contextValue = "ellmgate.mcpBanner"
  item.tooltip = text
  return item
}

function actionItem(node: McpActionNode): vscode.TreeItem {
  const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None)
  item.id = node.id
  item.iconPath = themeIcon("link-external", "list.warningForeground")
  item.contextValue = "ellmgate.mcpAction"
  item.tooltip = AUTHORISE_MESSAGE
  item.command = { command: "ellmgate.mcp.authorize", title: "Authorise", arguments: [node] }
  return item
}

function themeIcon(icon: string, color: string | undefined): vscode.ThemeIcon {
  return color ? new vscode.ThemeIcon(icon, new vscode.ThemeColor(color)) : new vscode.ThemeIcon(icon)
}
