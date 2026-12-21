<script lang="ts">
  import { getThemeState, setThemeMode, type ColorMode } from "#lib/stores/theme.svelte.ts"
  import { Monitor, Moon, Sun } from "@lucide/svelte"

  const themeState = getThemeState()

  const options = [
    { mode: "light", label: "Light theme", icon: Sun },
    { mode: "system", label: "Match system theme", icon: Monitor },
    { mode: "dark", label: "Dark theme", icon: Moon },
  ] as const satisfies ReadonlyArray<{ mode: ColorMode; label: string; icon: typeof Sun }>

  const activeIndex = $derived(Math.max(0, options.findIndex((option) => option.mode === themeState.mode)))
  let buttons = $state<HTMLButtonElement[]>([])

  type ViewTransitionDocument = Document & {
    startViewTransition?: (update: () => void) => { ready: Promise<void> }
  }

  function prefersReducedMotion(): boolean {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  }

  function choose(mode: ColorMode, origin: HTMLElement | null): void {
    if (mode === themeState.mode) return
    const doc = document as ViewTransitionDocument
    const wasDark = themeState.effectiveDark
    const willBeDark = mode === "dark" || (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches)
    if (!doc.startViewTransition || prefersReducedMotion() || !origin || wasDark === willBeDark) {
      setThemeMode(mode)
      return
    }
    const rect = origin.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
    const transition = doc.startViewTransition(() => setThemeMode(mode))
    void transition.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)", pseudoElement: "::view-transition-new(root)" },
      )
    })
  }

  function handleKeydown(event: KeyboardEvent): void {
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]
    if (!keys.includes(event.key)) return
    event.preventDefault()
    const last = options.length - 1
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? last
          : event.key === "ArrowLeft" || event.key === "ArrowUp"
            ? (activeIndex - 1 + options.length) % options.length
            : (activeIndex + 1) % options.length
    const button = buttons[next] ?? null
    button?.focus()
    choose(options[next].mode, button)
  }
</script>

<div class="theme-toggle" role="radiogroup" aria-label="Colour theme" tabindex="-1" onkeydown={handleKeydown}>
  <span class="theme-toggle-thumb" style="--theme-index: {activeIndex}" aria-hidden="true"></span>
  {#each options as option, index (option.mode)}
    {@const Icon = option.icon}
    {@const checked = themeState.mode === option.mode}
    <button
      bind:this={buttons[index]}
      type="button"
      role="radio"
      class="theme-toggle-option"
      data-mode={option.mode}
      aria-checked={checked}
      aria-label={option.label}
      title={option.label}
      tabindex={checked ? 0 : -1}
      onclick={(event) => choose(option.mode, event.currentTarget)}
    >
      <Icon class="theme-toggle-icon" strokeWidth={1.9} />
    </button>
  {/each}
</div>
