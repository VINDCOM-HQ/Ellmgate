const byAttr = (name: string, value: string) => `[${name}="${value}"]`
const component = (name: string) => byAttr("data-component", name)
const slot = (name: string) => byAttr("data-slot", name)
const action = (name: string) => byAttr("data-action", name)

const composer = component("composer")

const navRail = component("nav-rail-desktop")
const pickerRow = slot("picker-row")

export const dom = {
  composer,
  navRail,
  projectRows: "[data-project]",
  titlebarRight: "#ellmgate-titlebar-right",
  popoverBody: slot("pop-body"),
  dropdownPanel: component("drop-menu-panel"),
  inlineField: component("inline-field"),
  modalScrim: component("modal-scrim"),
  notice: component("notice"),
  button: component("btn"),
  ringMeter: component("ring-meter"),
  popoverPanel: component("pop-panel"),
  contextUsage: slot("context-usage"),
  contextUsageTokens: slot("context-usage-tokens"),
  contextUsageEmpty: slot("context-usage-empty"),
  contextUsageSplit: slot("context-usage-split"),
  contextCompact: action("context-compact"),
  codeView: component("code-view"),
  tabset: component("tabset"),
  contentTabs: `${component("tabset")}[data-variant="normal"]`,
  contentTab: slot("tabset-tab"),
  pickerRow,
  selectedPickerRow: `${pickerRow}[data-selected="true"]`,
  unselectedPickerRow: `${pickerRow}:not([data-selected="true"])`,
  chooserAnchor: slot("chooser-anchor"),
  chooserItem: slot("chooser-item"),
  switchRoot: component("flip"),
  switchInput: slot("flip-input"),
  switchControl: slot("flip-control"),
  fieldError: slot("text-field-error"),
  sendBlocked: slot("prompt-send-blocked"),
  turnSummary: slot("turn-summary"),
  variantCycle: action("model-variant-cycle"),
  promptDirectory: action("prompt-directory"),
  promptDock: component("prompt-dock"),
  promptSend: action("prompt-send"),
  permissionFrame: `${component("call-frame")}[data-permission="true"]`,
  questionFrame: `${component("call-frame")}[data-question="true"]`,
  askingAgent: slot("asking-agent"),
  approvalActions: slot("approval-actions"),
  approvalSessionScope: slot("approval-session-scope"),
  policyBlockNotice: component("policy-block-notice"),
  policyBlockText: slot("policy-block-text"),
  policyHold: component("policy-hold"),
  policyRetry: action("policy-retry"),
  policyContinue: action("policy-continue"),
  updateRequired: component("update-required"),
  elevatedBanner: component("elevated-banner"),
  backgroundProcesses: component("background-processes"),
  backgroundToggle: slot("background-toggle"),
  backgroundItem: slot("background-item"),
  backgroundStop: action("background-stop"),
  confirmStopProcess: action("confirm-stop-process"),
  requestOrigin: slot("request-origin"),
  subAgentTree: component("sub-agent-tree"),
  subAgentToggle: slot("sub-agent-toggle"),
  subAgentRow: slot("sub-agent-row"),
  subAgentWaiting: slot("sub-agent-waiting"),
  openSubAgent: action("open-sub-agent"),
  triggerResults: component("trigger-results"),
  triggerResult: slot("trigger-result"),
  improvementProgress: component("improvement-progress"),
  improvementPhase: slot("improvement-phase"),
  improvementAttempt: slot("improvement-attempt"),
  pendingLesson: slot("pending-lesson"),
  keepLesson: action("keep-lesson"),
  discardLesson: action("discard-lesson"),
  promptImprove: action("prompt-improve"),
} as const

export const settingsControl = {
  language: action("settings-language"),
  theme: action("settings-theme"),
  font: action("settings-font"),
  notifyAgent: action("settings-notifications-agent"),
  notifyPermissions: action("settings-notifications-permissions"),
  notifyErrors: action("settings-notifications-errors"),
  soundAgent: action("settings-sounds-agent"),
} as const

export const themeChoice = (choice: string) => byAttr("data-theme-choice", choice)

export const forProject = (slug: string) => ({
  row: byAttr("data-project", slug),
})

export const sessionRow = (sessionId: string) => `${navRail} [data-session-id="${sessionId}"]`
export const sessionLink = (sessionId: string) => `[data-session-id="${sessionId}"] a`
export const pickerRowWithKey = (key: string) => `${pickerRow}[data-key="${key}"]`
export const pickerRowWithKeyPrefix = (prefix: string) => `${pickerRow}[data-key^="${prefix}"]`
export const keybindButton = (id: string) => byAttr("data-keybind-id", id)
export const slashCommand = (id: string) => byAttr("data-slash-id", id)
