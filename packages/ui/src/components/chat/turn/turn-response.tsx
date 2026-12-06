import { useKitStrings } from "../../../providers/kit-strings"
import { Markdown } from "../../files/markdown"
import { CopyTextButton } from "../parts/copy-button"

export function TurnResponse(props: { text: string; blockId?: string; hasDiffs: boolean }) {
  const i18n = useKitStrings()
  return (
    <section data-slot="turn-summary">
      <div data-slot="turn-summary-head">
        <div data-slot="turn-summary-title-row">
          <h2 data-slot="turn-summary-title">{i18n.t("kit.reply.heading")}</h2>
          <div data-slot="turn-reply-copy">
            <CopyTextButton text={() => props.text} stopPropagation />
          </div>
        </div>
        <div data-slot="turn-reply">
          <Markdown data-slot="turn-prose" data-diffs={props.hasDiffs} text={props.text} cacheKey={props.blockId} />
        </div>
      </div>
    </section>
  )
}
