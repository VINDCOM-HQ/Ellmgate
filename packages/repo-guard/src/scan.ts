import { runEngine, type EngineMode, type EngineResult } from "./engine"
import { editionView } from "./rules/editions"
import type { ScanSet } from "./sources"
import { isRuleId, type RuleId } from "./types"
import type { Workspace } from "./workspace"

export function scanWith(
  workspace: Workspace,
  set: ScanSet,
  mode: EngineMode,
  skip: ReadonlySet<RuleId> = new Set(),
): EngineResult {
  return runEngine(set.files, {
    mode,
    scope: workspace.scope,
    skip,
    context: {
      config: workspace.config,
      editions: set.editions ? editionView(set.editions) : null,
      denylist: workspace.denylist,
    },
    allowlists: workspace.allowlists,
    baselines: workspace.baselines,
  })
}

export function parseSkip(value: string | undefined): Set<RuleId> {
  if (!value) return new Set()
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  const unknown = parts.filter((part) => !isRuleId(part))
  if (unknown.length > 0) throw new Error(`GUARD_SKIP names unknown rules: ${unknown.join(", ")}`)
  return new Set(parts.filter(isRuleId))
}
