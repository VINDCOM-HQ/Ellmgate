export type Language =
  | "ts"
  | "svelte"
  | "rust"
  | "sql"
  | "shell"
  | "powershell"
  | "yaml"
  | "toml"
  | "dockerfile"
  | "python"
  | "rpmspec"
  | "css"
  | "html"
  | "markdown"
  | "json"
  | "other"

const BY_EXTENSION: Readonly<Record<string, Language>> = {
  ".ts": "ts",
  ".tsx": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".js": "ts",
  ".jsx": "ts",
  ".mjs": "ts",
  ".cjs": "ts",
  ".svelte": "svelte",
  ".rs": "rust",
  ".sql": "sql",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".ps1": "powershell",
  ".psm1": "powershell",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".toml": "toml",
  ".py": "python",
  ".spec": "rpmspec",
  ".css": "css",
  ".scss": "css",
  ".html": "html",
  ".htm": "html",
  ".md": "markdown",
  ".mdx": "markdown",
  ".json": "json",
  ".jsonc": "json",
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

export function extensionOf(path: string): string {
  const name = baseName(path)
  const dot = name.lastIndexOf(".")
  return dot <= 0 ? "" : name.slice(dot).toLowerCase()
}

export function isDockerfile(path: string): boolean {
  const name = baseName(path)
  return name === "Dockerfile" || name.startsWith("Dockerfile.") || name.endsWith(".Dockerfile")
}

export function isShellHook(path: string): boolean {
  return /^(?:\.githooks|\.husky)\/[^/.]+$/.test(path)
}

const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "dash", "ksh", "zsh"])
const PYTHON = /^python[0-9.]*$/
const BYTE_ORDER_MARK = "\uFEFF"

function programName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

export function shebangInterpreter(firstLine: string): string | null {
  const withoutMark = firstLine.startsWith(BYTE_ORDER_MARK) ? firstLine.slice(BYTE_ORDER_MARK.length) : firstLine
  const line = withoutMark.endsWith("\r") ? withoutMark.slice(0, -1) : withoutMark
  if (!line.startsWith("#!")) return null
  const [program, ...args] = line
    .slice(2)
    .split(/[ \t]+/)
    .filter((word) => word !== "")
  if (!program) return null
  const name = programName(program)
  if (name !== "env") return name
  const target = args.find((arg) => !arg.startsWith("-") && !arg.includes("="))
  return target ? programName(target) : null
}

export function languageOfShebang(firstLine: string): Language {
  const interpreter = shebangInterpreter(firstLine)
  if (interpreter === null) return "other"
  if (SHELLS.has(interpreter)) return "shell"
  if (PYTHON.test(interpreter)) return "python"
  return "other"
}

export function languageOf(path: string, firstLine = ""): Language {
  if (isDockerfile(path)) return "dockerfile"
  if (isShellHook(path)) return "shell"
  const byExtension = BY_EXTENSION[extensionOf(path)]
  if (byExtension) return byExtension
  return extensionOf(path) === "" ? languageOfShebang(firstLine) : "other"
}

export function isTsDeclaration(path: string): boolean {
  return /\.d\.[cm]?ts$/.test(path)
}
