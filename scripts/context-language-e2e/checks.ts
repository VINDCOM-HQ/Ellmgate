import { summary } from "./lib"
import { languageChecks } from "./language"
import { gatewayContextChecks } from "./gateway-context"
import { engineContextChecks } from "./engine-context"
import { retentionChecks } from "./retention"
import { formatterChecks, memorySecurityChecks } from "./console-checks"
import { agentsMdChecks } from "./agents-md"

const SECTIONS: Record<string, () => Promise<void>> = {
  language: languageChecks,
  "gateway-context": gatewayContextChecks,
  "engine-context": engineContextChecks,
  retention: retentionChecks,
  formatters: formatterChecks,
  memory: memorySecurityChecks,
  "agents-md": agentsMdChecks,
}

const requested = process.argv.slice(3)
const chosen = requested.length > 0 ? requested : Object.keys(SECTIONS)
const unknown = chosen.filter((name) => !(name in SECTIONS))
if (unknown.length > 0) throw new Error(`unknown sections: ${unknown.join(", ")}`)

for (const name of chosen) {
  process.stdout.write(`== ${name}\n`)
  const run = SECTIONS[name]
  if (run) await run()
}
process.exit(summary())
