export const MODEL_SESSION_VIEW_PROMPT = "Run the scripted session view exercise."
export const MODEL_SESSION_VIEW_ADDRESS = "http://127.0.0.1:4321/preview"
export const BROWSER_CONTEXT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Vl2UAAAAASUVORK5CYII="
export const BROWSER_CONTEXT_TEXT = "The example page"
export const TERMINAL_COMMAND_PROMPT = "Suggest a command for the terminal test."
export const TERMINAL_COMMAND_SCRIPT = `Write-Output 'first line'
Write-Output 'second line'`
export const TERMINAL_COMMAND_REPLY = ["```powershell", TERMINAL_COMMAND_SCRIPT, "```", "", "```typescript", "const count = 1", "```"].join("\n")
export const BROWSER_CONTEXT_REPLY = "The model received the screenshot and page diagnostics."
