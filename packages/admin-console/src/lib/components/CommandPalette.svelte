<script lang="ts">
  import { goto } from "$app/navigation"
  import { Search } from "@lucide/svelte"
  import {
    commandPaletteSectionLabel,
    canViewSidebarNavItem,
    sidebarNav,
    visibleNavShortcuts,
    configSubsections,
    operationsSubsections,
  } from "#lib/sidebar-nav.ts"
  import { resolveSidebarIcon } from "#lib/sidebar-icon-map.ts"
  import Sheet from "./Sheet.svelte"

  let {
    open = $bindable(false),
    permissionFlags = {},
  }: {
    open?: boolean
    permissionFlags?: Record<string, boolean>
  } = $props()

  let query = $state("")
  let selectedIndex = $state(0)
  let inputEl: HTMLInputElement | undefined = $state()

  type PaletteItem = {
    href: string
    label: string
    icon: string
    section: string
    keywords: string[]
    subtitle?: string
  }

  const sidebarItems = $derived(
    sidebarNav
      .filter((item) => canViewSidebarNavItem(item, permissionFlags))
      .map((item) => ({
        href: item.href,
        label: item.label,
        icon: item.icon,
        section: commandPaletteSectionLabel(item.section, item.subsection),
        keywords: [...(item.keywords ?? [])],
      })),
  )

  const shortcutItems = $derived(
    visibleNavShortcuts(permissionFlags).map(({ shortcut, parent }) => ({
      href: shortcut.href,
      label: shortcut.label,
      icon: shortcut.icon,
      section: commandPaletteSectionLabel(parent.section, parent.subsection),
      keywords: [...shortcut.keywords],
      subtitle: `${parent.label} section`,
    })),
  )

  const allItems = $derived<PaletteItem[]>([...sidebarItems, ...shortcutItems])

  function matchesQuery(item: PaletteItem, q: string): boolean {
    return (
      item.label.toLowerCase().includes(q) ||
      item.section.toLowerCase().includes(q) ||
      item.keywords.some((keyword) => keyword.toLowerCase().includes(q)) ||
      (item.subtitle?.toLowerCase().includes(q) ?? false)
    )
  }

  const filtered = $derived.by(() => {
    if (!query.trim()) {
      return allItems
    }
    const q = query.toLowerCase()
    return allItems.filter((item) => matchesQuery(item, q))
  })

  const placeholder = "Search pages..."

  $effect(() => {
    if (flatItems.length > 0) {
      selectedIndex = Math.min(selectedIndex, flatItems.length - 1)
    } else {
      selectedIndex = 0
    }
  })

  $effect(() => {
    if (open) {
      query = ""
      selectedIndex = 0
      setTimeout(() => inputEl?.focus(), 50)
    }
  })

  function navigate(item: PaletteItem): void {
    open = false
    goto(item.href)
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      open = false
      return
    }
    if (e.key === "ArrowDown") {
      e.preventDefault()
      selectedIndex = Math.min(selectedIndex + 1, Math.max(flatItems.length - 1, 0))
      return
    }
    if (e.key === "ArrowUp") {
      e.preventDefault()
      selectedIndex = Math.max(selectedIndex - 1, 0)
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      if (flatItems[selectedIndex]) {
        navigate(flatItems[selectedIndex])
      }
    }
  }

  type PaletteSubgroup = { sub: string | null; items: PaletteItem[] }
  type PaletteGroup = { primary: string; icon: string | null; color: string; subgroups: PaletteSubgroup[] }

  const fallbackChipColor = "var(--ellmgate-text-secondary)"

  const primarySectionMeta = [
    { label: "Overview", icon: null, color: "var(--ellmgate-text-secondary)" },
    { label: "Identity & Access", icon: "user-cog", color: "var(--ellmgate-info)" },
    { label: "Configuration", icon: "sliders-horizontal", color: "var(--ellmgate-accent)" },
    { label: "Operations", icon: "gauge", color: "var(--ellmgate-success)" },
    { label: "System", icon: "server", color: "var(--ellmgate-warning)" },
  ] as const

  const primaryOrder = primarySectionMeta.map((entry) => entry.label as string)
  const primaryIcons = new Map<string, string | null>(
    primarySectionMeta.map((entry) => [entry.label as string, entry.icon]),
  )
  const primaryColors = new Map<string, string>(
    primarySectionMeta.map((entry) => [entry.label as string, entry.color]),
  )
  const subOrderByPrimary: Record<string, string[]> = {
    Configuration: configSubsections.map((entry) => entry.label),
    Operations: operationsSubsections.map((entry) => entry.label),
  }

  const NO_SUB = "\u0000"

  function splitSection(section: string): { primary: string; sub: string | null } {
    const parts = section.split(" · ")
    if (parts.length < 2) {
      return { primary: section, sub: null }
    }
    return { primary: parts[0], sub: parts.slice(1).join(" · ") }
  }

  const groupedItems = $derived.by((): PaletteGroup[] => {
    const primaries = new Map<string, Map<string, PaletteItem[]>>()

    for (const item of filtered) {
      const { primary, sub } = splitSection(item.section)
      const subs = primaries.get(primary) ?? new Map<string, PaletteItem[]>()
      const key = sub ?? NO_SUB
      subs.set(key, [...(subs.get(key) ?? []), item])
      primaries.set(primary, subs)
    }

    const orderedPrimaries = [
      ...primaryOrder.filter((primary) => primaries.has(primary)),
      ...[...primaries.keys()].filter((primary) => !primaryOrder.includes(primary)),
    ]

    return orderedPrimaries.map((primary) => {
      const subs = primaries.get(primary) ?? new Map<string, PaletteItem[]>()
      const subOrder = subOrderByPrimary[primary] ?? []
      const orderedSubKeys = [
        ...(subs.has(NO_SUB) ? [NO_SUB] : []),
        ...subOrder.filter((sub) => subs.has(sub)),
        ...[...subs.keys()].filter((sub) => sub !== NO_SUB && !subOrder.includes(sub)),
      ]
      return {
        primary,
        icon: primaryIcons.get(primary) ?? null,
        color: primaryColors.get(primary) ?? fallbackChipColor,
        subgroups: orderedSubKeys.map((key) => ({
          sub: key === NO_SUB ? null : key,
          items: subs.get(key) ?? [],
        })),
      }
    })
  })

  const flatItems = $derived(
    groupedItems.flatMap((group) => group.subgroups.flatMap((subgroup) => subgroup.items)),
  )
</script>

<Sheet bind:open title="Search" width="lg">
  {#snippet content()}
    <div class="flex h-full flex-col">
      <div class="flex items-center gap-3 border-b border-[var(--ellmgate-border)] px-4">
        <Search class="h-4 w-4 text-[var(--ellmgate-text-secondary)] shrink-0" />
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          placeholder={placeholder}
          class="flex-1 bg-transparent py-4 text-sm text-[var(--ellmgate-text)] placeholder:text-[var(--ellmgate-text-secondary)] focus:outline-none"
          onkeydown={handleKeydown}
        />
      </div>

      <div class="flex-1 overflow-y-auto py-2" role="listbox" aria-live="polite">
        {#if flatItems.length === 0}
          <div class="px-4 py-8 text-center text-sm text-[var(--ellmgate-text-secondary)]">
            No results found
          </div>
        {:else}
          {#each groupedItems as group, groupIndex (group.primary)}
            {@const PrimaryIcon = group.icon ? resolveSidebarIcon(group.icon) : null}
            <div
              style="--chip: {group.color}"
              class={groupIndex === 0
                ? "pt-1"
                : "mt-1.5 border-t border-[var(--ellmgate-border)] pt-3"}
            >
              <div class="flex items-center justify-start gap-2 px-5 pb-1 text-left">
                {#if PrimaryIcon}
                  <span class="flex h-3.5 w-3.5 shrink-0 items-center justify-center" style="color: var(--chip)">
                    <PrimaryIcon class="h-3.5 w-3.5" strokeWidth={1.75} />
                  </span>
                {/if}
                <span
                  class="text-[11px] font-semibold uppercase tracking-wide"
                  style="color: color-mix(in srgb, var(--chip) 78%, var(--ellmgate-text))"
                >
                  {group.primary}
                </span>
              </div>
              {#each group.subgroups as subgroup (subgroup.sub ?? "")}
                {#if subgroup.sub}
                  <div
                    class="px-5 pt-2 pb-1 text-left text-[10px] font-medium uppercase tracking-wider"
                    style="color: color-mix(in srgb, var(--chip) 52%, var(--ellmgate-text-secondary))"
                  >
                    {subgroup.sub}
                  </div>
                {/if}
                <div class="flex flex-wrap gap-2 px-5 py-1">
                  {#each subgroup.items as item (item.href + item.label)}
                    {@const globalIndex = flatItems.indexOf(item)}
                    {@const IconComponent = resolveSidebarIcon(item.icon)}
                    <button
                      type="button"
                      class="palette-chip {globalIndex === selectedIndex ? 'palette-chip-active' : ''}"
                      onclick={() => navigate(item)}
                      onmouseenter={() => (selectedIndex = globalIndex)}
                      role="option"
                      aria-selected={globalIndex === selectedIndex}
                      title={item.subtitle ?? item.label}
                    >
                      {#if IconComponent}
                        <IconComponent class="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                      {/if}
                      <span class="truncate max-w-[13rem]">{item.label}</span>
                    </button>
                  {/each}
                </div>
              {/each}
            </div>
          {/each}
        {/if}
      </div>
    </div>
  {/snippet}
</Sheet>
