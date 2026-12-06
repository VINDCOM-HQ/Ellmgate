import { demoIdentity } from "./product-demo-scenarios"

export const VSCODE_PLACEHOLDER = "Ask Ellmgate anything, or type ! for a shell command"

export const VSCODE_HERO = "What are we working on?"

export const VSCODE_HINT_LEAD = "Ask a question, or select code and run"

export const VSCODE_HINT_COMMAND = "Add Selection to Chat"

export const VSCODE_HINT_TAIL = ". Proposed edits open as diffs for your approval."

export const VSCODE_NEW_CHAT = "New chat"

export const VSCODE_MODE = "community"

export const VSCODE_CONNECTED = "Connected"

export const VSCODE_CONTAINER_TITLE = "Ellmgate"

export const VSCODE_CHAT_VIEW = "Chat"

export const VSCODE_MCP_VIEW = "MCP Servers"

export const VSCODE_CHIP = { succeeded: "done", blocked: "blocked", running: "running" } as const

export const VSCODE_STATUS_ITEMS = [
  { icon: "lock", label: "Ellmgate" },
  { icon: "user", label: demoIdentity.email },
  { icon: "check", label: "Community" },
  { icon: "check", label: "Synced" },
] as const

export const VSCODE_STATUS_RIGHT = ["Ln 4, Col 27", "Spaces: 2", "UTF-8", "LF"] as const

export const VSCODE_BRANCH = "fix/payments-config"

export interface VscodeCodeToken {
  readonly text: string
  readonly role: "property" | "operator" | "string" | "number" | "comment"
}

export const VSCODE_EDITOR_TABS = ["config.env", "rounding.ts"] as const

export const VSCODE_EDITOR_LINES: readonly (readonly VscodeCodeToken[])[] = [
  [{ text: "# billing-service runtime settings", role: "comment" }],
  [
    { text: "NODE_ENV", role: "property" },
    { text: "=", role: "operator" },
    { text: "production", role: "string" },
  ],
  [
    { text: "PORT", role: "property" },
    { text: "=", role: "operator" },
    { text: "8080", role: "number" },
  ],
  [
    { text: "INVOICE_ROUNDING", role: "property" },
    { text: "=", role: "operator" },
    { text: "half-even", role: "string" },
  ],
  [
    { text: "LOG_LEVEL", role: "property" },
    { text: "=", role: "operator" },
    { text: "info", role: "string" },
  ],
]
