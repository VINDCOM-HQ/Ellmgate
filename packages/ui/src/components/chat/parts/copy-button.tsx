import { createSignal, onCleanup } from "solid-js"
import { useKitStrings } from "../../../providers/kit-strings"
import { GlyphButton } from "../../controls/glyph-button"
import { Tooltip } from "../../overlays/tooltip"

const COPIED_MS = 2000

export function CopyTextButton(props: { text: () => string; stopPropagation?: boolean }) {
  const i18n = useKitStrings()
  const [copied, setCopied] = createSignal(false)
  let reset: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(reset))

  const label = () => i18n.t(copied() ? "kit.bubble.copied" : "kit.bubble.copy")
  const copy = async (event: MouseEvent) => {
    if (props.stopPropagation) event.stopPropagation()
    const text = props.text()
    if (!text) return
    await navigator.clipboard.writeText(text)
    setCopied(true)
    clearTimeout(reset)
    reset = setTimeout(() => setCopied(false), COPIED_MS)
  }

  return (
    <Tooltip content={label()} placement="top" gutter={8}>
      <GlyphButton
        glyph={copied() ? "check" : "copy"}
        size="sm"
        look="outlined"
        aria-label={label()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={copy}
      />
    </Tooltip>
  )
}
