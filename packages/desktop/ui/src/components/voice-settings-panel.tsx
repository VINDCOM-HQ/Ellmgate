import { Component, For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { useVoice } from "@/context/voice"

export type VoiceInputMode = "hands-free" | "push-to-talk"

export type VoicePreferences = {
  inputMode: VoiceInputMode
  voiceURI: string
  rate: number
}

type VoiceSettingsPanelProps = {
  open: boolean
  prefs: VoicePreferences
  onPrefsChange: (update: Partial<VoicePreferences>) => void
  onClose: () => void
}

type VoiceOption = {
  uri: string
  name: string
  lang: string
}

const RATE_MIN = 0.5
const RATE_MAX = 2.0
const RATE_STEP = 0.1

export const VoiceSettingsPanel: Component<VoiceSettingsPanelProps> = (props) => {
  const voice = useVoice()
  const [voices, setVoices] = createSignal<VoiceOption[]>([])

  const refreshVoices = () => {
    const raw = voice.tts.listVoices()
    const options: VoiceOption[] = raw.map((v) => ({
      uri: v.voiceURI,
      name: v.name,
      lang: v.lang,
    }))
    const isNeural = (v: VoiceOption) => v.name.includes("Online") || v.name.includes("Natural")
    setVoices(
      [...options].sort((a, b) => {
        const aN = isNeural(a) ? 0 : 1
        const bN = isNeural(b) ? 0 : 1
        if (aN !== bN) return aN - bN
        return a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name)
      }),
    )
  }

  onMount(() => {
    refreshVoices()
    if (typeof speechSynthesis !== "undefined") {
      speechSynthesis.addEventListener("voiceschanged", refreshVoices)
      onCleanup(() => speechSynthesis.removeEventListener("voiceschanged", refreshVoices))
    }
  })

  createEffect(() => {
    voice.tts.setVoiceURI(props.prefs.voiceURI)
    voice.tts.setRate(props.prefs.rate)
  })

  const rateLabel = () => {
    const r = props.prefs.rate
    if (r === 1) return "1x"
    return `${r.toFixed(1)}x`
  }

  return (
    <Show when={props.open}>
      <div
        class="w-full border-t border-border/40 bg-inset/50 px-4 py-3"
        role="region"
        aria-label="Voice settings"
      >
        <div class="mb-3 flex items-center justify-between">
          <h3 class="type-label-sm text-foreground">Voice Settings</h3>
          <button
            type="button"
            class="flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-hover"
            onClick={props.onClose}
            aria-label="Close settings"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6l-12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
            </svg>
          </button>
        </div>

        <fieldset class="mb-3">
          <legend class="mb-1.5 type-label-sm text-muted-foreground">Input Mode</legend>
          <div class="flex gap-2">
            <ModeButton
              active={props.prefs.inputMode === "hands-free"}
              onClick={() => props.onPrefsChange({ inputMode: "hands-free" })}
              label="Hands-free"
              description="Auto-detect speech pauses"
            />
            <ModeButton
              active={props.prefs.inputMode === "push-to-talk"}
              onClick={() => props.onPrefsChange({ inputMode: "push-to-talk" })}
              label="Push to Talk"
              description="Hold Space to speak"
            />
          </div>
        </fieldset>

        <div class="mb-3">
          <label class="mb-1.5 block type-label-sm text-muted-foreground" for="voice-select">
            Voice
          </label>
          <Show when={voices().length > 0} fallback={<p class="type-body-sm text-muted-foreground">Loading voices...</p>}>
            <select
              id="voice-select"
              class="w-full rounded-lg border border-border bg-inset px-3 py-1.5 type-body-sm text-foreground outline-none focus:border-ring"
              value={props.prefs.voiceURI}
              onChange={(e) => props.onPrefsChange({ voiceURI: e.currentTarget.value })}
            >
              <option value="">Auto (best neural voice)</option>
              <For each={voices()}>
                {(v) => (
                  <option value={v.uri}>
                    {v.name.includes("Online") || v.name.includes("Natural") ? "\u2728 " : ""}
                    {v.name} ({v.lang})
                  </option>
                )}
              </For>
            </select>
          </Show>
        </div>

        <div>
          <div class="mb-1.5 flex items-center justify-between">
            <label class="type-label-sm text-muted-foreground" for="rate-slider">
              Speed
            </label>
            <span class="type-body-sm text-muted-foreground">{rateLabel()}</span>
          </div>
          <input
            id="rate-slider"
            type="range"
            min={RATE_MIN}
            max={RATE_MAX}
            step={RATE_STEP}
            value={props.prefs.rate}
            onInput={(e) => props.onPrefsChange({ rate: parseFloat(e.currentTarget.value) })}
            class="w-full accent-primary"
          />
        </div>
      </div>
    </Show>
  )
}

function ModeButton(props: { active: boolean; onClick: () => void; label: string; description: string }) {
  return (
    <button
      type="button"
      class="flex flex-1 flex-col items-center gap-0.5 rounded-lg border px-3 py-2 text-center transition-colors"
      classList={{
        "border-primary/60 bg-primary/10 text-foreground": props.active,
        "border-border bg-inset text-muted-foreground hover:bg-hover": !props.active,
      }}
      onClick={props.onClick}
    >
      <span class="type-label-sm">{props.label}</span>
      <span class="type-body-sm text-xs text-muted-foreground">{props.description}</span>
    </button>
  )
}
