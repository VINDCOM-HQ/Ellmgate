import { For } from "solid-js"
import { useWebuiTheme } from "@/context/webui-theme"
import type { WebuiThemeId } from "@/utils/webui-theme"

const WEBUI_THEME_OPTIONS: { id: WebuiThemeId; label: string }[] = [
  { id: "dark", label: "Dark" },
  { id: "dim", label: "Dim" },
  { id: "light", label: "Light" },
]

export function WebuiAppearanceThemeRow() {
  const { theme, setTheme } = useWebuiTheme()
  return (
    <div class="px-3 pb-3 pt-1">
      <p class="mb-2 text-[11px] font-medium uppercase tracking-wide text-subtle-foreground">Theme</p>
      <div class="flex rounded-lg border border-border bg-card p-0.5" role="radiogroup" aria-label="Color theme">
        <For each={WEBUI_THEME_OPTIONS}>
          {(o) => (
            <button
              type="button"
              role="radio"
              aria-checked={theme() === o.id}
              class="min-w-0 flex-1 rounded-md px-2 py-1 text-center text-[11px] font-medium transition-colors"
              classList={{
                "bg-[color:var(--webui-selected-surface)] text-foreground shadow-sm": theme() === o.id,
                "text-muted-foreground hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground":
                  theme() !== o.id,
              }}
              onClick={() => setTheme(o.id)}
            >
              {o.label}
            </button>
          )}
        </For>
      </div>
    </div>
  )
}
