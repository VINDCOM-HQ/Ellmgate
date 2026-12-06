import type { AnalyzedFile } from "../analysis"
import type { Language } from "../language"
import type { Finding } from "../types"
import { finding, type FileRule, type RuleContext } from "./rule"

const SCRIPT_LANGUAGES: ReadonlySet<Language> = new Set(["shell", "powershell", "yaml", "dockerfile", "json", "toml"])

const PIPE_TO_SHELL = /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b/
const PIPE_TO_IEX = /\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(?:iex|Invoke-Expression)\b/i
const RAW_RUNNER = /(?:^|[\s;&|(`"'])(bunx|npx|pnpx|pnpm\s+dlx|yarn\s+dlx|bun\s+x)\s/

function lineFindings(file: AnalyzedFile, rawRunnerScope: boolean): Finding[] {
  return file.lines().flatMap((line, index) => {
    const found: Finding[] = []
    if (PIPE_TO_SHELL.test(line) || PIPE_TO_IEX.test(line)) {
      found.push(
        finding("banned-shell", file, {
          line: index + 1,
          message: "a download piped to a shell; fetch a pinned release and verify its SHA-256 first",
          match: line.trim(),
        }),
      )
    }
    const runner = rawRunnerScope ? RAW_RUNNER.exec(line) : null
    if (runner) {
      found.push(
        finding("banned-shell", file, {
          line: index + 1,
          message: `${runner[1]} in a hook or CI file can fetch unpinned code; run the locked tool with bun run`,
          match: line.trim(),
        }),
      )
    }
    return found
  })
}

export const bannedShell: FileRule = {
  id: "banned-shell",
  communityOnly: false,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) => {
    const rawRunnerScope = context.config.matchers.isRawRunnerPath(file.path)
    if (!SCRIPT_LANGUAGES.has(file.language) && !rawRunnerScope) return []
    return lineFindings(file, rawRunnerScope)
  },
}
