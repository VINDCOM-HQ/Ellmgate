import { Dialog as DialogBase } from "@kobalte/core/dialog"
import { useKitStrings } from "../../providers/kit-strings"
import { GlyphButton } from "../controls/glyph-button"
import { keepOpenForWindowChrome } from "../../primitives/window-chrome"

export type LightboxProps = {
  src: string
  alt?: string
}

export function Lightbox(props: LightboxProps) {
  const i18n = useKitStrings()
  return (
    <div data-component="lightbox">
      <DialogBase.Content data-slot="lightbox-panel" onInteractOutside={keepOpenForWindowChrome}>
        <DialogBase.CloseButton
          data-slot="lightbox-close"
          as={GlyphButton}
          glyph="close"
          look="outlined"
          aria-label={i18n.t("kit.button.close")}
        />
        <img data-slot="lightbox-img" src={props.src} alt={props.alt ?? i18n.t("kit.lightbox.alt")} />
      </DialogBase.Content>
    </div>
  )
}
