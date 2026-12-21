<script lang="ts">
  import { page } from "$app/state"
  import { buildTopBarBreadcrumbs } from "#lib/sidebar-nav.ts"
  import { breadcrumbLabelFor } from "#lib/stores/breadcrumb-label.svelte.ts"
  import ThemeToggle from "#lib/components/ThemeToggle.svelte"
  import { ChevronRight, LogOut, Search } from "@lucide/svelte"

  let {
    consoleUser = null,
    healthStatus = "ok",
    onOpenCommandPalette,
    onlogout,
  }: {
    consoleUser?: { email: string; displayName: string } | null
    healthStatus?: "ok" | "degraded" | "error"
    onOpenCommandPalette?: () => void
    onlogout: () => void
  } = $props()

  const isMac = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent)
  const crumbs = $derived.by(() => {
    const built = buildTopBarBreadcrumbs(page.url.pathname)
    const override = breadcrumbLabelFor(page.url.pathname)
    if (!override || built.length === 0) return built
    return [...built.slice(0, -1), { ...built[built.length - 1], label: override }]
  })

  const health = $derived(
    healthStatus === "ok"
      ? { tone: "green", label: "Operational" }
      : healthStatus === "degraded"
        ? { tone: "amber", label: "Degraded" }
        : { tone: "red", label: "Unavailable" },
  )

  const displayName = $derived(consoleUser?.displayName?.trim() || consoleUser?.email || "Signed in")
  const initials = $derived(
    displayName
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join("") || "?",
  )

  let menuOpen = $state(false)
  let menuButton = $state<HTMLButtonElement | null>(null)
  let menuPanel = $state<HTMLDivElement | null>(null)

  function closeMenu(returnFocus = false): void {
    menuOpen = false
    if (returnFocus) menuButton?.focus()
  }

  function toggleMenu(): void {
    menuOpen = !menuOpen
    if (menuOpen) {
      queueMicrotask(() => menuPanel?.querySelector<HTMLElement>("[role='menuitem']")?.focus())
    }
  }

  function handleWindowPointer(event: PointerEvent): void {
    if (!menuOpen) return
    const target = event.target
    if (!(target instanceof Node)) return
    if (menuPanel?.contains(target) || menuButton?.contains(target)) return
    closeMenu()
  }

  function handleMenuKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault()
      closeMenu(true)
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const items = Array.from(
      menuPanel?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? [],
    )
    if (items.length === 0) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length
    items[next]?.focus()
  }
</script>

<svelte:window onpointerdown={handleWindowPointer} />

<header class="topbar matte edge-line-bottom">
  <nav aria-label="Breadcrumb" class="min-w-0 flex-1">
    <ol class="flex min-w-0 items-center gap-1.5">
      {#each crumbs as crumb, index (index)}
        {@const last = index === crumbs.length - 1}
        <li class="flex min-w-0 items-center gap-1.5 {last ? '' : 'shrink-0'}">
          {#if crumb.href && !last}
            <a href={crumb.href} class="topbar-crumb">{crumb.label}</a>
          {:else}
            <span class="topbar-crumb" aria-current={last ? "page" : undefined}>{crumb.label}</span>
          {/if}
          {#if !last}
            <ChevronRight class="h-3.5 w-3.5 shrink-0 text-[var(--ellmgate-text-secondary)] opacity-60" strokeWidth={2} />
          {/if}
        </li>
      {/each}
    </ol>
  </nav>

  {#if onOpenCommandPalette}
    <button type="button" class="topbar-search hidden md:inline-flex" onclick={onOpenCommandPalette}>
      <Search class="h-4 w-4 shrink-0" strokeWidth={1.75} />
      <span class="flex-1 text-left">Search or jump to</span>
      <kbd class="kbd">{isMac ? "⌘" : "Ctrl"} K</kbd>
    </button>
    <button
      type="button"
      class="topbar-icon md:hidden"
      onclick={onOpenCommandPalette}
      aria-label="Search"
      title="Search"
    >
      <Search class="h-4 w-4" strokeWidth={1.75} />
    </button>
  {/if}

  <ThemeToggle />

  <span class="topbar-health" data-tone={healthStatus} role="status" title="Console status: {health.label}">
    <span class="status-dot" data-tone={health.tone} aria-hidden="true"></span>
    <span class="hidden sm:inline">{health.label}</span>
    <span class="sr-only sm:hidden">Console status: {health.label}</span>
  </span>

  <div class="relative">
    <button
      bind:this={menuButton}
      type="button"
      class="flex items-center gap-2 rounded-full p-0.5 transition-colors hover:bg-[color-mix(in_srgb,var(--ellmgate-text)_7%,transparent)]"
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      aria-label="Account menu for {displayName}"
      onclick={toggleMenu}
    >
      <span class="topbar-avatar" aria-hidden="true">{initials}</span>
    </button>

    {#if menuOpen}
      <div
        bind:this={menuPanel}
        class="menu-panel animate-scale-in absolute right-0 top-[calc(100%+0.5rem)] z-50 w-64 origin-top-right"
        role="menu"
        tabindex="-1"
        aria-label="Account"
        onkeydown={handleMenuKeydown}
      >
        <div class="px-2.5 pb-2 pt-1.5">
          <p class="truncate text-sm font-medium text-[var(--ellmgate-text)]">{displayName}</p>
          {#if consoleUser?.email && consoleUser.email !== displayName}
            <p class="truncate font-mono text-xs text-[var(--ellmgate-text-secondary)]">{consoleUser.email}</p>
          {/if}
        </div>
        <div class="mx-1 my-1 h-px bg-[var(--ellmgate-border)]" role="separator"></div>
        <button
          type="button"
          role="menuitem"
          class="menu-item text-[var(--ellmgate-error)]"
          onclick={() => {
            closeMenu()
            onlogout()
          }}
        >
          <LogOut class="h-4 w-4" strokeWidth={1.75} />
          Sign Out
        </button>
      </div>
    {/if}
  </div>
</header>
