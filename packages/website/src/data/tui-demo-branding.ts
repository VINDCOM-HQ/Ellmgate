export const TUI_BRAND_LINE = "◇  ELLMGATE"

export const TUI_TAGLINE = "terminal agent"

export const TUI_HOME_INTRO = "Type a message below to start a new session."

export const TUI_HOME_COMMANDS = [
  { key: "/", label: "commands" },
  { key: "/sessions", label: "open a previous session" },
  { key: "/help", label: "keys" },
] as const

export const TUI_HOME_TIP = "Press / for commands and @ to attach a file."

export const TUI_COMPOSER_PLACEHOLDER = "Type a message  ·  Enter send  ·  Shift+Enter or Ctrl+J newline  ·  / commands"

export const TUI_FOOTER_HINT_IDLE = "Shift+Tab cycles mode · / commands · @ files"

export const TUI_FOOTER_HINT_BUSY = "esc interrupt · tab/enter queue"

export const TUI_SPINNER = "⠋"

export const TUI_FACE_IDLE = "[^_^]"

export const TUI_FACE_BUSY = "[o_o]"

export const TUI_LIMIT_LABEL = "LIMIT REACHED"
