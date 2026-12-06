import { ControlCase } from "../case/schema"

export const FAKE_MODEL_PREFIX = "conformance-"
export const TITLE_MODEL_ID = "conformance-title"
export const TITLE_REPLY = "Conformance chat"
export const AUXILIARY_MODEL_PREFIX = "conformance-auxiliary-"

export function fakeModelId(alias: ControlCase.ModelAlias): string {
  return `${FAKE_MODEL_PREFIX}${alias}`
}

export function aliasOf(modelId: string): ControlCase.ModelAlias | null {
  if (!modelId.startsWith(FAKE_MODEL_PREFIX)) return null
  const parsed = ControlCase.ModelAlias.safeParse(modelId.slice(FAKE_MODEL_PREFIX.length))
  return parsed.success ? parsed.data : null
}

export class ScriptBook {
  private replies: readonly ControlCase.ScriptedReply[] = []
  private used: ReadonlySet<number> = new Set()

  load(replies: readonly ControlCase.ScriptedReply[]): void {
    this.replies = [...replies]
    this.used = new Set()
  }

  clear(): void {
    this.load([])
  }

  take(modelId: string, requestText: string): ControlCase.ScriptedReply | null {
    const alias = aliasOf(modelId)
    const index = this.replies.findIndex(
      (reply, position) =>
        (reply.repeat || !this.used.has(position)) &&
        (reply.model === undefined || reply.model === alias) &&
        (reply.match === undefined || requestText.includes(reply.match)),
    )
    if (index < 0) return null
    this.used = new Set([...this.used, index])
    return this.replies[index] ?? null
  }
}
