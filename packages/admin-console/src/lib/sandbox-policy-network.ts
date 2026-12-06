export type SandboxMode = "off" | "workspace" | "strict"
export type NetworkStatus = "open" | "blocked" | "allow-listed"

export function effectiveNetworkStatus(policy: {
  mode: SandboxMode
  allowNetwork: boolean
  allowHosts: string[]
}): NetworkStatus {
  if (policy.mode === "off") return "open"
  if (policy.allowHosts.length > 0) return "allow-listed"
  return policy.allowNetwork ? "open" : "blocked"
}
