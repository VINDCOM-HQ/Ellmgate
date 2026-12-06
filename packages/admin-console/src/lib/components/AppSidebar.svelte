<script lang="ts">
  import { imageFallback } from "#lib/image-fallback.ts"
  import { page } from "$app/state"
  import {
    getSidebarState,
    sidebarUi,
    toggleSidebar,
  } from "#lib/stores/sidebar.svelte.ts"
import {
  buildInitialExpandedSubsections,
  canViewSidebarNavItem,
  enterpriseFeatureAccessForHref,
  isNavItemLicensed,
  expandedNavForPath,
  isNavItemActive,
  isSectionExpanded,
  isSidebarSectionActive,
  sectionDomId,
  sectionStorageKey,
  sidebarNav,
  sidebarSections,
  subsectionDomId,
  subsectionKeysForSection,
  subsectionStorageKey,
  toggleExpandedSection,
  toggleExpandedSubsection,
  type ExpandedSubsections,
  type SidebarNavItem,
} from "#lib/sidebar-nav.ts"
  import { cycleTheme, getThemeState } from "#lib/stores/theme.svelte.ts"
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
  import type { License } from "@vindcom/platform-core/schemas/license"
  import { resolveSidebarIcon } from "#lib/sidebar-icon-map.ts"
  import { LICENSE_ACTIVATION_HREF } from "#lib/license-page.ts"
  import {
    Power,
    ChevronDown,
    Lock,
    Rocket,
    KeyRound,
    Sun,
    Moon,
    Monitor,
    Search,
  } from "@lucide/svelte"

  let {
    branding,
    permissionFlags = {},
    licenseFeatureAccess = {},
    gettingStartedLabel = "Getting Started",
    showGettingStartedNav = true,
    licenseTier = "community",
    licenseActivated = false,
    healthStatus = "ok",
    onOpenCommandPalette,
    onlogout,
  }: {
    branding: {
      appShortName: string
      logoLight: string
      logoDark: string
      logoCollapsed?: string
    }
    permissionFlags?: Record<string, boolean>
    licenseFeatureAccess?: Partial<Record<License.FeatureFlagKey, FeatureAccess>>
    gettingStartedLabel?: string
    showGettingStartedNav?: boolean
    licenseTier?: License.Tier
    licenseActivated?: boolean
    healthStatus?: "ok" | "degraded" | "error"
    onOpenCommandPalette?: () => void
    onlogout: () => void
  } = $props()

  const isMac =
    typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent)
  const healthLabel = $derived(
    healthStatus === "ok"
      ? "All systems operational"
      : healthStatus === "degraded"
        ? "Degraded performance"
        : "System error",
  )

  const licenseBadgeLabel = $derived(
    licenseActivated ? licenseTier.charAt(0).toUpperCase() + licenseTier.slice(1) : "Activate license",
  )

  let logoError = $state(false)
  let collapsedLogoError = $state(false)
  const themeState = getThemeState()
  const themeLabel = $derived(
    themeState.mode === "light" ? "Light" : themeState.mode === "dark" ? "Dark" : "System",
  )
  const sidebar = getSidebarState()
  const collapsedLogoSrc = () => branding.logoCollapsed ?? "/assets/branding/logo-mark-collapsed.png"

  let expandedSubs = $state<ExpandedSubsections>(buildInitialExpandedSubsections())
  let lastSidebarSyncKey = $state("")
  let openFlyoutSectionKey = $state<string | null>(null)
  let flyoutAnchorTop = $state(0)

  function canViewNavItem(item: SidebarNavItem): boolean {
    return canViewSidebarNavItem(item, permissionFlags) && isNavItemLicensed(item, licenseFeatureAccess)
  }

  const effectiveSidebarNav = sidebarNav

  const visibleSections = sidebarSections

  function visibleSectionItems(sectionKey: string): SidebarNavItem[] {
    return effectiveSidebarNav.filter((item) => item.section === sectionKey && canViewNavItem(item))
  }

  function isSectionActive(sectionKey: string, currentPath: string): boolean {
    return isSidebarSectionActive(sectionKey, currentPath, permissionFlags)
  }

  function visibleSubsectionItems(section: string, subsection: string): SidebarNavItem[] {
    return sidebarNav.filter(
      (item) => item.section === section && item.subsection === subsection && canViewNavItem(item),
    )
  }

  function toggleSubsection(key: string): void {
    expandedSubs = toggleExpandedSubsection(expandedSubs, key)
  }

  function toggleSection(sectionKey: string): void {
    expandedSubs = toggleExpandedSection(expandedSubs, sectionStorageKey(sectionKey))
  }

  function isActive(href: string, currentPath: string): boolean {
    return isNavItemActive(href, currentPath, effectiveSidebarNav, page.url.searchParams)
  }

  function handleKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
      e.preventDefault()
      toggleSidebar()
      return
    }
    if (e.key === "Escape") {
      if (openFlyoutSectionKey !== null) {
        e.preventDefault()
        openFlyoutSectionKey = null
      }
    }
  }

  function closeSectionFlyout(): void {
    openFlyoutSectionKey = null
  }

  function toggleSectionFlyout(sectionKey: string, event: MouseEvent): void {
    const button = event.currentTarget
    if (!(button instanceof HTMLElement)) return
    if (openFlyoutSectionKey === sectionKey) {
      openFlyoutSectionKey = null
      return
    }
    flyoutAnchorTop = button.getBoundingClientRect().top
    openFlyoutSectionKey = sectionKey
  }

  function flyoutSectionLabel(sectionKey: string): string | null {
    return sidebarSections.find((entry) => entry.key === sectionKey)?.label ?? null
  }

  $effect(() => {
    if (sidebar.effectivelyExpanded && openFlyoutSectionKey !== null) {
      openFlyoutSectionKey = null
    }
  })

  $effect(() => {
    const path = page.url.pathname
    const syncKey = path
    if (syncKey === lastSidebarSyncKey) return
    lastSidebarSyncKey = syncKey

    expandedSubs = expandedNavForPath(path, expandedSubs, sidebarNav)
    openFlyoutSectionKey = null
  })

  const gettingStartedActive = $derived(isActive("/getting-started", page.url.pathname))
  const sidebarDisplayWidth = $derived(
    sidebarUi.dragWidth !== null
      ? `${sidebarUi.dragWidth}px`
      : sidebar.effectivelyExpanded
        ? "var(--sidebar-width)"
        : "var(--sidebar-collapsed-width)",
  )

</script>

<svelte:window onkeydown={handleKeydown} />

<aside
  class="fixed left-0 top-[var(--app-inset)] bottom-[var(--app-inset)] z-30 flex flex-col overflow-hidden app-sidebar transition-[width] duration-200 ease-out"
  style="width: {sidebarDisplayWidth}"
>
  <div
    class="relative flex shrink-0
      {sidebar.effectivelyExpanded
        ? 'items-center px-4'
        : 'px-2 items-center justify-center'}"
    style="height: {sidebar.effectivelyExpanded
      ? 'var(--sidebar-brand-height-expanded)'
      : 'var(--sidebar-brand-height-collapsed)'}"
  >
    {#if sidebar.effectivelyExpanded}
      <div class="flex h-9 w-full min-w-0 items-center justify-start gap-1.5">
        {#if !logoError}
          <img
            src={collapsedLogoSrc()}
            alt=""
            class="h-9 w-9 shrink-0 object-contain"
            {@attach imageFallback(() => { logoError = true })}
          />
        {:else}
          <div
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white text-sm font-bold"
            style="background: var(--gradient-primary)"
          >
            {branding.appShortName.charAt(0)}
          </div>
        {/if}
        <img
          src="/assets/branding/text-logo-dark.svg"
          alt="Ellmgate"
          class="dark:hidden h-[0.9rem] w-auto shrink-0 translate-y-1 object-contain"
        />
        <img
          src="/assets/branding/text-logo-light.svg"
          alt="Ellmgate"
          class="hidden dark:block h-[0.9rem] w-auto shrink-0 translate-y-1 object-contain"
        />
      </div>
    {:else}
      <button
        type="button"
        onclick={toggleSidebar}
        class="sidebar-collapsed-control text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)] focus:outline-none focus-visible:bg-[var(--sb-hover)]"
        title="Expand sidebar (Ctrl+\\)"
        aria-label="Expand sidebar"
      >
        {#if !collapsedLogoError}
          <img
            src={collapsedLogoSrc()}
            alt=""
            class="h-9 w-9 shrink-0 object-contain -mt-3"
            {@attach imageFallback(() => { collapsedLogoError = true })}
          />
        {:else}
          <span
            class="flex h-9 w-9 -mt-3 items-center justify-center rounded-md text-white text-xs font-bold"
            style="background: var(--gradient-primary)"
          >
            {branding.appShortName.charAt(0)}
          </span>
        {/if}
      </button>
    {/if}
  </div>

  {#snippet flyoutNavLink(item: SidebarNavItem)}
    {@const active = isActive(item.href, page.url.pathname)}
    {@const IconComponent = resolveSidebarIcon(item.icon)}
    {@const routeAccess = enterpriseFeatureAccessForHref(licenseFeatureAccess, item.href)}
    {@const showLicenseBadge = routeAccess !== null && routeAccess !== "available"}
    <a
      href={item.href}
      aria-current={active ? "page" : undefined}
      role="menuitem"
      onclick={closeSectionFlyout}
      class="group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-all duration-150
        {active ? 'sidebar-nav-active' : 'text-[var(--sb-text)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]'}"
    >
      {#if active}
        <span
          class="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-0.5 rounded-full"
          style="background: var(--gradient-primary)"
        ></span>
      {/if}
      <span class="flex h-5 w-5 shrink-0 items-center justify-center">
        {#if IconComponent}
          <IconComponent class="h-[18px] w-[18px]" strokeWidth={1.75} />
        {/if}
      </span>
      <span class="truncate">{item.label}</span>
      {#if showLicenseBadge && routeAccess}
        <span
          class="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--sb-badge)] text-[var(--sb-text)]"
          title={featureAccessMessage(routeAccess) ?? "Licensed feature"}
          aria-label={featureAccessMessage(routeAccess) ?? "Licensed feature"}
        >
          <Lock class="h-3 w-3" strokeWidth={2.25} />
        </span>
      {/if}
    </a>
  {/snippet}

  {#snippet collapsedSectionFlyout(sectionKey: string)}
    {@const sectionLabel = flyoutSectionLabel(sectionKey)}
    {@const subsections = subsectionKeysForSection(sectionKey)}
    <div
      class="sidebar-flyout fixed z-50 min-w-[220px] max-w-[280px] rounded-xl border border-[var(--sb-border)] py-2 shadow-xl"
      style="left: var(--sidebar-collapsed-width); top: {flyoutAnchorTop}px"
      role="menu"
      aria-label={sectionLabel ?? undefined}
    >
      {#if sectionLabel}
        <div class="px-3 pb-2 pt-1 text-sm font-medium text-[var(--sb-muted)]">
          {sectionLabel}
        </div>
      {/if}
      {#if subsections}
        {@const subKeys = new Set(subsections.map((sub) => sub.key))}
        {@const ungrouped = visibleSectionItems(sectionKey).filter(
          (item) => !item.subsection || !subKeys.has(item.subsection),
        )}
        {#if ungrouped.length > 0}
          <div class="px-1">
            {#each ungrouped as item (item.href)}
              {@render flyoutNavLink(item)}
            {/each}
          </div>
        {/if}
        {#each subsections as sub (sub.key)}
          {@const items = visibleSubsectionItems(sectionKey, sub.key)}
          {#if items.length > 0}
            <div
              class="px-3 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wider text-[var(--sb-muted)]"
              title={"description" in sub && typeof sub.description === "string" ? sub.description : undefined}
            >
              {sub.label}
            </div>
            <div class="px-1">
              {#each items as item (item.href)}
                {@render flyoutNavLink(item)}
              {/each}
            </div>
          {/if}
        {/each}
      {:else}
        <div class="px-1">
          {#each visibleSectionItems(sectionKey) as item (item.href)}
            {@render flyoutNavLink(item)}
          {/each}
        </div>
      {/if}
    </div>
  {/snippet}

  {#snippet navLink(item: SidebarNavItem, showLabel: boolean)}
    {@const active = isActive(item.href, page.url.pathname)}
    {@const IconComponent = resolveSidebarIcon(item.icon)}
    {@const routeAccess = enterpriseFeatureAccessForHref(licenseFeatureAccess, item.href)}
    {@const showLicenseBadge = showLabel && routeAccess !== null && routeAccess !== "available"}
    <a
      href={item.href}
      aria-current={active ? "page" : undefined}
      class="group relative flex items-center rounded-lg text-sm font-medium transition-all duration-150
        {showLabel ? 'gap-3 px-3 py-2' : 'sidebar-collapsed-control'}
        {active ? 'sidebar-nav-active' : 'text-[var(--sb-text)] hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]'}"
      title={!showLabel ? item.label : undefined}
    >
      {#if active && showLabel}
        <span
          class="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-5 rounded-full"
          style="background: var(--gradient-primary)"
        ></span>
      {/if}
      <span class="flex shrink-0 items-center justify-center {showLabel ? 'h-5 w-5' : 'h-7 w-7'}">
        {#if IconComponent}
          <IconComponent
            class={showLabel ? 'h-[18px] w-[18px]' : 'h-5 w-5'}
            strokeWidth={1.75}
          />
        {/if}
      </span>
      {#if showLabel}
        <span class="truncate">{item.label}</span>
        {#if showLicenseBadge && routeAccess}
          <span
            class="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--sb-badge)] text-[var(--sb-text)]"
            title={featureAccessMessage(routeAccess) ?? "Licensed feature"}
            aria-label={featureAccessMessage(routeAccess) ?? "Licensed feature"}
          >
            <Lock class="h-3 w-3" strokeWidth={2.25} />
          </span>
        {/if}
      {/if}
    </a>
  {/snippet}

  {#snippet sectionWithSubsections(sectionKey: string, subs: ReadonlyArray<{ key: string; label: string }>)}
    {@const subKeys = new Set(subs.map((sub) => sub.key))}
    {#each visibleSectionItems(sectionKey).filter((item) => !item.subsection || !subKeys.has(item.subsection)) as item (item.href)}
      {@render navLink(item, true)}
    {/each}
    {@render subsectionGroup(sectionKey, subs)}
  {/snippet}

  {#snippet subsectionGroup(
    section: string,
    subs: ReadonlyArray<{ key: string; label: string }>,
  )}
    {#each subs as sub (sub.key)}
      {@const items = visibleSubsectionItems(section, sub.key)}
      {#if items.length > 0}
        {@const storageKey = subsectionStorageKey(section, sub.key)}
        {@const domId = subsectionDomId(storageKey)}
        {@const expanded = expandedSubs[storageKey] === true}
        <div class="mb-1">
          <button
            type="button"
            onclick={() => toggleSubsection(storageKey)}
            aria-expanded={expanded}
            aria-controls={domId}
            class="flex w-full items-center gap-2 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-[var(--sb-muted)] hover:text-[var(--sb-text-strong)] transition-colors duration-150"
          >
            <ChevronDown
              class="h-3 w-3 shrink-0 text-[var(--sb-muted)] transition-transform duration-200 {expanded ? '-rotate-180' : ''}"
              strokeWidth={2}
            />
            <span class="truncate">{sub.label}</span>
          </button>
          {#if expanded}
            <div id={domId} role="group" aria-label="{sub.label} navigation">
              {#each items as item (item.href)}
                {@render navLink(item, true)}
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/each}
  {/snippet}

  <nav
    class="sidebar-scroll flex-1 overflow-y-auto overflow-x-hidden px-2 py-4
      {sidebar.effectivelyExpanded ? 'space-y-5' : 'sidebar-collapsed-rail sidebar-scroll-collapsed'}"
  >
    {#each visibleSections as section (section.key)}
      {@const sectionKey = sectionStorageKey(section.key)}
      {@const sectionExpanded = section.label ? isSectionExpanded(expandedSubs, sectionKey) : true}
      {@const showSectionItems = !sidebar.effectivelyExpanded || sectionExpanded}
      <div class={sidebar.effectivelyExpanded ? undefined : 'sidebar-collapsed-rail'}>
        {#if section.label && sidebar.effectivelyExpanded}
          <button
            type="button"
            onclick={() => toggleSection(section.key)}
            aria-expanded={sectionExpanded}
            aria-controls={sectionDomId(section.key)}
            class="flex w-full items-center gap-3 px-3 text-left transition-colors duration-150 hover:text-[var(--sb-text-strong)]
              mb-1 py-1"
          >
            <span class="min-w-0 flex-1 truncate text-[10px] font-semibold uppercase tracking-wider text-[var(--sb-heading)]">
              {section.label}
            </span>
            <ChevronDown
              class="h-3 w-3 shrink-0 text-[var(--sb-muted)] transition-transform duration-200 {sectionExpanded ? '-rotate-180' : ''}"
              strokeWidth={2}
            />
          </button>
        {:else if section.label && visibleSectionItems(section.key).length > 0}
          {@const SectionIcon = section.icon ? resolveSidebarIcon(section.icon) : null}
          {@const sectionActive = isSectionActive(section.key, page.url.pathname)}
          <button
            type="button"
            onclick={(event) => toggleSectionFlyout(section.key, event)}
            aria-expanded={openFlyoutSectionKey === section.key}
            aria-haspopup="menu"
            class="sidebar-collapsed-control text-[var(--sb-text)] transition-all duration-150 hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)] focus:outline-none focus-visible:bg-[var(--sb-hover)]
              {sectionActive ? 'sidebar-nav-active' : ''}"
            title={section.label}
            aria-label={section.label}
          >
            {#if SectionIcon}
              <SectionIcon class="h-5 w-5" strokeWidth={1.75} />
            {/if}
          </button>
        {/if}

        {#if showSectionItems && sidebar.effectivelyExpanded}
          <div id={section.label ? sectionDomId(section.key) : undefined} role={section.label ? "group" : undefined} aria-label={section.label ?? undefined}>
            {#if subsectionKeysForSection(section.key)}
              {@render sectionWithSubsections(section.key, subsectionKeysForSection(section.key) ?? [])}
            {:else}
              {#each visibleSectionItems(section.key) as item (item.href)}
                {@render navLink(item, true)}
              {/each}
            {/if}
          </div>
        {:else if !sidebar.effectivelyExpanded && section.key === "overview"}
          {#each visibleSectionItems(section.key) as item (item.href)}
            {@render navLink(item, false)}
          {/each}
        {/if}
      </div>
    {/each}
  </nav>

  {#if !sidebar.effectivelyExpanded && openFlyoutSectionKey}
    <button
      type="button"
      class="sidebar-flyout-backdrop fixed inset-0 z-40"
      aria-label="Close navigation menu"
      onclick={closeSectionFlyout}
    ></button>
    {@render collapsedSectionFlyout(openFlyoutSectionKey)}
  {/if}

  <div
    class="p-2
      {sidebar.effectivelyExpanded ? undefined : 'sidebar-collapsed-rail'}"
  >
    {#if onOpenCommandPalette}
      {#if sidebar.effectivelyExpanded}
        <button
          type="button"
          onclick={onOpenCommandPalette}
          class="mb-2 flex w-full items-center gap-2 rounded-lg border border-[var(--sb-border)] px-3 py-2 text-sm text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
        >
          <Search class="h-4 w-4 shrink-0" strokeWidth={1.75} />
          <span class="truncate text-xs">Quick Search menu</span>
          <kbd class="ml-auto rounded border border-[var(--sb-border)] bg-[var(--sb-hover)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--sb-muted)]">
            {isMac ? "⌘" : "Ctrl"}K
          </kbd>
        </button>
      {:else}
        <button
          type="button"
          onclick={onOpenCommandPalette}
          class="sidebar-collapsed-control mb-1 text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
          title="Search (⌘/Ctrl K)"
          aria-label="Search"
        >
          <Search class="h-5 w-5" strokeWidth={1.75} />
        </button>
      {/if}
    {/if}
    {#if sidebar.effectivelyExpanded}
      <div class="mb-2 flex items-center justify-center gap-2">
        <a
          href={LICENSE_ACTIVATION_HREF}
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--sb-border)] text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
          title="Go to license activation"
          aria-label="License: {licenseBadgeLabel}"
        >
          <KeyRound class="h-3.5 w-3.5" strokeWidth={1.75} />
        </a>
        {#if !showGettingStartedNav}
          <a
            href="/getting-started"
            aria-current={gettingStartedActive ? "page" : undefined}
            class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--sb-border)] text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
            title={gettingStartedLabel}
            aria-label={gettingStartedLabel}
          >
            <Rocket class="h-3.5 w-3.5" strokeWidth={1.75} />
          </a>
        {/if}
        <button
          type="button"
          onclick={cycleTheme}
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--sb-border)] text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
          title="Theme: {themeLabel} (click to change)"
          aria-label="Switch color theme, current setting {themeLabel}"
        >
          {#if themeState.mode === "light"}
            <Sun class="h-3.5 w-3.5" strokeWidth={1.75} />
          {:else if themeState.mode === "dark"}
            <Moon class="h-3.5 w-3.5" strokeWidth={1.75} />
          {:else}
            <Monitor class="h-3.5 w-3.5" strokeWidth={1.75} />
          {/if}
        </button>
        <span
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--sb-border)]"
          role="img"
          title={healthLabel}
          aria-label={healthLabel}
        >
          {#if healthStatus === "ok"}
            <span class="h-2 w-2 rounded-full bg-emerald-500"></span>
          {:else if healthStatus === "degraded"}
            <span class="h-2 w-2 rounded-full bg-amber-500 animate-pulse"></span>
          {:else}
            <span class="h-2 w-2 rounded-full bg-red-500 animate-pulse"></span>
          {/if}
        </span>
        <button
          type="button"
          onclick={onlogout}
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--sb-border)] text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--ellmgate-error)]"
          title="Sign Out"
          aria-label="Sign Out"
        >
          <Power class="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>
    {:else}
      <a
        href={LICENSE_ACTIVATION_HREF}
        class="sidebar-collapsed-control mb-1 text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
        title="License: {licenseBadgeLabel}"
        aria-label="License: {licenseBadgeLabel}"
      >
        <KeyRound class="h-5 w-5" strokeWidth={1.75} />
      </a>
      {#if !showGettingStartedNav}
        <a
          href="/getting-started"
          aria-current={gettingStartedActive ? "page" : undefined}
          class="sidebar-collapsed-control mb-1 text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
          title={gettingStartedLabel}
          aria-label={gettingStartedLabel}
        >
          <Rocket class="h-5 w-5" strokeWidth={1.75} />
        </a>
      {/if}
      <button
        type="button"
        onclick={cycleTheme}
        class="sidebar-collapsed-control mb-1 text-[var(--sb-text)] transition-colors hover:bg-[var(--sb-hover)] hover:text-[var(--sb-text-strong)]"
        title="Theme: {themeLabel} (click to change)"
        aria-label="Switch color theme, current setting {themeLabel}"
      >
        {#if themeState.mode === "light"}
          <Sun class="h-5 w-5" strokeWidth={1.75} />
        {:else if themeState.mode === "dark"}
          <Moon class="h-5 w-5" strokeWidth={1.75} />
        {:else}
          <Monitor class="h-5 w-5" strokeWidth={1.75} />
        {/if}
      </button>
      <span
        class="sidebar-collapsed-control mb-1"
        role="img"
        title={healthLabel}
        aria-label={healthLabel}
      >
        {#if healthStatus === "ok"}
          <span class="h-2.5 w-2.5 rounded-full bg-emerald-500"></span>
        {:else if healthStatus === "degraded"}
          <span class="h-2.5 w-2.5 rounded-full bg-amber-500 animate-pulse"></span>
        {:else}
          <span class="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse"></span>
        {/if}
      </span>
    {/if}
    {#if showGettingStartedNav}
      <a
        href="/getting-started"
        aria-current={gettingStartedActive ? "page" : undefined}
        class="btn-primary mb-2 flex items-center rounded-lg font-semibold transition-all duration-150
          {sidebar.effectivelyExpanded ? 'w-full gap-3 px-3 py-2.5' : 'sidebar-collapsed-control'}"
        title={!sidebar.effectivelyExpanded ? gettingStartedLabel : undefined}
      >
        <span class="flex shrink-0 items-center justify-center {sidebar.effectivelyExpanded ? 'h-5 w-5' : 'h-7 w-7'}">
          <Rocket
            class={sidebar.effectivelyExpanded ? "h-[18px] w-[18px]" : "h-5 w-5"}
            strokeWidth={1.75}
          />
        </span>
        {#if sidebar.effectivelyExpanded}
          <span class="truncate">{gettingStartedLabel}</span>
        {/if}
      </a>
    {/if}
    {#if !sidebar.effectivelyExpanded}
      <button
        onclick={onlogout}
        class="sidebar-collapsed-control flex items-center rounded-lg text-sm font-medium text-[var(--sb-text)] hover:bg-[var(--sb-hover)] hover:text-[var(--ellmgate-error)] transition-all duration-150"
        title="Sign Out"
      >
        <span class="flex h-7 w-7 shrink-0 items-center justify-center">
          <Power class="h-5 w-5" strokeWidth={1.75} />
        </span>
      </button>
    {/if}
  </div>
</aside>

<button
  type="button"
  onclick={toggleSidebar}
  class="sidebar-toggle-tab"
  style="left: calc({sidebarDisplayWidth} + var(--app-inset) - 0.5rem)"
  title={sidebar.effectivelyExpanded ? "Collapse sidebar (Ctrl+\\)" : "Expand sidebar (Ctrl+\\)"}
  aria-label={sidebar.effectivelyExpanded ? "Collapse sidebar" : "Expand sidebar"}
></button>
