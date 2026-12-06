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
  titlebarRight: "#ellmgate-titlebar-right",
  popoverBody: slot("pop-body"),
  popoverPanel: component("pop-panel"),
  dropdownAnchor: slot("drop-menu-anchor"),
  dropdownPanel: component("drop-menu-panel"),
  inlineField: component("inline-field"),
  modalScrim: component("modal-scrim"),
  notice: component("notice"),
  button: component("btn"),
  ringMeter: component("ring-meter"),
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
} as const

export const settingsControl = {
  language: action("settings-language"),
  colorScheme: action("settings-color-scheme"),
  palette: action("settings-theme"),
  font: action("settings-font"),
  notifyAgent: action("settings-notifications-agent"),
  notifyPermissions: action("settings-notifications-permissions"),
  notifyErrors: action("settings-notifications-errors"),
  soundAgent: action("settings-sounds-agent"),
  updatesOnStartup: action("settings-updates-startup"),
  releaseNotes: action("settings-release-notes"),
} as const

export const forProject = (slug: string) => ({
  switcher: `${navRail} ${action("project-switch")}[data-project="${slug}"]`,
  hoverClose: `${action("project-close-hover")}[data-project="${slug}"]`,
  menuTrigger: `${navRail} ${action("project-menu")}[data-project="${slug}"]`,
  headerMenuTrigger: `${action("project-menu")}[data-project="${slug}"]`,
})

export const sessionRow = (sessionId: string) => `${navRail} [data-session-id="${sessionId}"]`
export const sessionLink = (sessionId: string) => `[data-session-id="${sessionId}"] a`
export const pickerRowWithKey = (key: string) => `${pickerRow}[data-key="${key}"]`
export const pickerRowWithKeyPrefix = (prefix: string) => `${pickerRow}[data-key^="${prefix}"]`
export const keybindButton = (id: string) => byAttr("data-keybind-id", id)
export const slashCommand = (id: string) => byAttr("data-slash-id", id)
