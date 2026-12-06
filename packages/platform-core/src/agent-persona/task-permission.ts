type PermissionValue = string | Record<string, string>

function patternMatches(pattern: string, value: string): boolean {
  if (pattern === "*") return true
  if (pattern.endsWith("*")) {
    const prefix = pattern.slice(0, -1)
    return prefix.length === 0 || value.startsWith(prefix)
  }
  return pattern === value
}

function lastMatchingTaskAction(
  rules: ReadonlyArray<{ pattern: string; action: string }>,
  subagentName: string,
): string | undefined {
  let last: string | undefined
  for (const rule of rules) {
    if (patternMatches(rule.pattern, subagentName)) {
      last = rule.action
    }
  }
  return last
}

function collectTaskRules(permission: Record<string, PermissionValue>): Array<{ pattern: string; action: string }> {
  const rules: Array<{ pattern: string; action: string }> = []
  const taskVal = permission.task
  if (taskVal && typeof taskVal === "object" && !Array.isArray(taskVal)) {
    for (const [pattern, action] of Object.entries(taskVal)) {
      if (typeof action === "string") {
        rules.push({ pattern, action })
      }
    }
  }
  const wildcard = permission["*"]
  if (typeof wildcard === "string") {
    rules.push({ pattern: "*", action: wildcard })
  }
  return rules
}

export function isTaskDelegationAllowed(
  permission: Record<string, PermissionValue> | null | undefined,
  subagentName: string,
): boolean {
  if (!permission || Object.keys(permission).length === 0) {
    return true
  }

  const taskRules = collectTaskRules(permission)
  if (taskRules.length > 0) {
    const action = lastMatchingTaskAction(taskRules, subagentName)
    if (action === "deny") return false
    if (action === "allow") return true
    if (action === "ask") return true
  }

  const wildcard = permission["*"]
  if (typeof wildcard === "string") {
    if (wildcard === "deny") return false
    if (wildcard === "allow") {
      const explicit = permission[subagentName]
      if (explicit === "deny") return false
      return true
    }
  }

  return true
}
