export namespace DelegatedBearer {
  export const AZP = "ellmgate-bot-host"
  export const TOOLS = ["recall", "remember"] as const
  export type Tool = (typeof TOOLS)[number]
}
