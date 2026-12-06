import { Select } from "@ellmgate-ai/ui/controls/select"
import { Switch } from "@ellmgate-ai/ui/controls/switch"
import { useLocale } from "@/context/locale/locale"
import { CHIME_OPTIONS, playChime, type ToneID } from "@/utils/chime"
import { SettingsRow } from "./layout"
import { findBy } from "./general-options"
import { createToneAudition } from "./tone-audition"

export const SELECT_LOOK = { look: "outlined", size: "sm", compact: true } as const

const SOUNDS = [...CHIME_OPTIONS]
const toneAudition = createToneAudition(playChime)

export type RowCopyKey =
  | "preferences.row.language"
  | "preferences.row.scheme"
  | "preferences.row.accent"
  | "preferences.row.font"
  | "preferences.row.whatsNew"
  | "preferences.row.autoCheck"
  | "preferences.row.manualCheck"

export function useRowCopy() {
  const { t } = useLocale()
  return (key: RowCopyKey) => ({ title: t(`${key}.title`), description: t(`${key}.description`) })
}

type RowText = { action: string; title: string; description: string }

export function ToggleRow(props: RowText & { checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <SettingsRow title={props.title} description={props.description}>
      <div data-action={props.action}>
        <Switch checked={props.checked} disabled={props.disabled} onChange={(on) => props.onChange(on)} />
      </div>
    </SettingsRow>
  )
}

export function SoundRow(props: RowText & { value: ToneID; onPick: (id: ToneID) => void }) {
  const { t } = useLocale()
  return (
    <SettingsRow title={props.title} description={props.description}>
      <Select
        {...SELECT_LOOK}
        data-action={props.action}
        options={SOUNDS}
        selected={findBy(SOUNDS, (option) => option.id, props.value)}
        keyOf={(option) => option.id}
        textOf={(option) => t(option.label)}
        onPreview={(option) => {
          if (option) toneAudition.audition(option.id)
        }}
        onChoose={(option) => {
          if (!option) return
          props.onPick(option.id)
          toneAudition.audition(option.id)
        }}
      />
    </SettingsRow>
  )
}
