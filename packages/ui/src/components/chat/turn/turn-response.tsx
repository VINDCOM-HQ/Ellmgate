import { turnPersonaLabel } from "../../../primitives/turn-persona"
import type { TerminalAction } from "../../../markdown/enhance"
import { Markdown } from "../../files/markdown"
import { CopyTextButton } from "../parts/copy-button"

export function TurnResponse(props: { agent?: string; text: string; blockId?: string; hasDiffs: boolean; terminalAction?: TerminalAction }) {
  return (
    <section data-slot="turn-summary" data-chat-block={props.blockId}>
      <div data-slot="turn-summary-head">
        <div data-slot="turn-summary-title-row">
          <h2 data-slot="turn-summary-title">{turnPersonaLabel(props.agent)}</h2>
          <div data-slot="turn-reply-copy">
            <CopyTextButton text={() => props.text} stopPropagation />
          </div>
        </div>
        <div data-slot="turn-reply">
          <Markdown data-slot="turn-prose" data-diffs={props.hasDiffs} text={props.text} cacheKey={props.blockId} terminalAction={props.terminalAction} />
        </div>
      </div>
    </section>
  )
}
