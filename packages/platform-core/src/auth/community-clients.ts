import z from "zod"

export const COMMUNITY_TOKEN_AUDIENCE = "ellmgate-gateway"

export namespace CommunityClient {
  export const Id = z.enum(["ellmgate-webui", "ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode"])
  export type Id = z.infer<typeof Id>

  const ID_TO_AGENT_TYPE: Record<Id, string> = {
    "ellmgate-webui": "webui",
    "ellmgate-tui": "tui",
    "ellmgate-desktop": "desktop",
    "ellmgate-vscode": "vscode",
  }

  export const ALL: readonly Id[] = Id.options

  export function isValid(value: string): value is Id {
    return Id.safeParse(value).success
  }

  export function agentType(id: Id): string {
    return ID_TO_AGENT_TYPE[id]
  }
}
