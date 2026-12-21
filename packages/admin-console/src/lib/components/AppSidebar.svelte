<script lang="ts">
  import { imageFallback } from "#lib/image-fallback.ts"
  import { page } from "$app/state"
  import { getSidebarState, sidebarUi, toggleSidebar } from "#lib/stores/sidebar.svelte.ts"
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
  import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
  import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
  import type { License } from "@vindcom/platform-core/schemas/license"
  import { resolveSidebarIcon } from "#lib/sidebar-icon-map.ts"
  import { LICENSE_ACTIVATION_HREF } from "#lib/license-page.ts"
  import { ChevronDown, ChevronLeft, Lock, Rocket } from "@lucide/svelte"

  let {
    branding,
    permissionFlags = {},
    licenseFeatureAccess = {},
    gettingStartedLabel = "Getting Started",
    showGettingStartedNav = true,
    setupProgress = null,
    licenseTier = "community",
    licenseActivated = false,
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
    setupProgress?: { complete: number; total: number } | null
    licenseTier?: License.Tier
    licenseActivated?: boolean
  } = $props()

  const editionLabel = $derived(
    licenseActivated ? licenseTier.charAt(0).toUpperCase() + licenseTier.slice(1) : "Community",
  )
  const editionKey = $derived(licenseActivated && licenseTier !== "community" ? "enterprise" : "community")
  const setupPercent = $derived(
    setupProgress && setupProgress.total > 0
      ? Math.round((setupProgress.complete / setupProgress.total) * 100)
      : 0,
  )

  let logoError = $state(false)
  let collapsedLogoError = $state(false)
  const sidebar = getSidebarState()
  const collapsedLogoSrc = () => branding.logoCollapsed ?? "/assets/branding/logo-mark-collapsed.png"

  let expandedSubs = $state<ExpandedSubsections>(buildInitialExpandedSubsections())
  let lastSidebarSyncKey = $state("")
  let openFlyoutSectionKey = $state<string | null>(null)
  let flyoutAnchorTop = $state(0)

  function canViewNavItem(item: SidebarNavItem): boolean {
    return canViewSidebarNavItem(item, permissionFlags) && isNavItemLicensed(item, licenseFeatureAccess)
  }

  function visibleSectionItems(sectionKey: string): SidebarNavItem[] {
    return sidebarNav.filter((item) => item.section === sectionKey && canViewNavItem(item))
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
    return isNavItemActive(href, currentPath, sidebarNav, page.url.searchParams)
  }

  function handleKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
      e.preventDefault()
      toggleSidebar()
      return
    }
    if (e.key === "Escape" && openFlyoutSectionKey !== null) {
      e.preventDefault()
      openFlyoutSectionKey = null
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
    if (path === lastSidebarSyncKey) return
    lastSidebarSyncKey = path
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
  class="app-sidebar fixed left-0 top-0 bottom-0 z-30 flex flex-col overflow-hidden transition-[width] duration-200 ease-out"
  style="width: {sidebarDisplayWidth}"
  aria-label="Main navigation"
>
  <div
    class="relative flex shrink-0 items-center {sidebar.effectivelyExpanded ? 'sidebar-brand-row gap-2' : 'justify-center px-2'}"
    style="height: var(--topbar-height); margin-top: var(--app-inset)"
  >
    {#if sidebar.effectivelyExpanded}
      <a href="/" class="sidebar-brand-chip flex shrink-0 items-center gap-2" aria-label="{branding.appShortName} dashboard">
        {#if !logoError}
          <img
            src={collapsedLogoSrc()}
            alt=""
            class="sidebar-brand-mark shrink-0 object-contain"
            {@attach imageFallback(() => { logoError = true })}
          />
        {:else}
          <span
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm font-bold text-[var(--ellmgate-primary-foreground)]"
            style="background: var(--gradient-primary)"
          >
            {branding.appShortName.charAt(0)}
          </span>
        {/if}
        <img
          src="/assets/branding/text-logo-light.svg"
          alt={branding.appShortName}
          class="sidebar-brand-word w-auto shrink-0 translate-y-px object-contain"
        />
      </a>
      <a
        href={LICENSE_ACTIVATION_HREF}
        class="sidebar-edition ml-auto"
        data-edition={editionKey}
        title={licenseActivated ? `${editionLabel} edition` : "Community edition. Activate a licence"}
      >
        {editionLabel}
      </a>
    {:else}
      <button
        type="button"
        onclick={toggleSidebar}
        class="sidebar-collapsed-control sidebar-link"
        title="Expand sidebar (Ctrl+\\)"
        aria-label="Expand sidebar"
      >
        {#if !collapsedLogoError}
          <img
            src={collapsedLogoSrc()}
            alt=""
            class="sidebar-brand-chip sidebar-brand-chip--mark h-8 w-8 shrink-0 object-contain"
            {@attach imageFallback(() => { collapsedLogoError = true })}
          />
        {:else}
          <span
            class="flex h-8 w-8 items-center justify-center rounded-md text-xs font-bold text-[var(--ellmgate-primary-foreground)]"
            style="background: var(--gradient-primary)"
          >
            {branding.appShortName.charAt(0)}
          </span>
        {/if}
      </button>
    {/if}
  </div>

  {#snippet licenseLock(item: SidebarNavItem)}
    {@const routeAccess = enterpriseFeatureAccessForHref(licenseFeatureAccess, item.href)}
    {#if routeAccess !== null && routeAccess !== "available"}
      <span
        class="ml-auto flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--sb-badge)] text-[var(--sb-muted)]"
        title={featureAccessMessage(routeAccess) ?? "Licensed feature"}
        aria-label={featureAccessMessage(routeAccess) ?? "Licensed feature"}
      >
        <Lock class="h-3 w-3" strokeWidth={2.25} />
      </span>
    {/if}
  {/snippet}

  {#snippet flyoutNavLink(item: SidebarNavItem)}
    {@const active = isActive(item.href, page.url.pathname)}
    {@const IconComponent = resolveSidebarIcon(item.icon)}
    <a
      href={item.href}
      aria-current={active ? "page" : undefined}
      role="menuitem"
      onclick={closeSectionFlyout}
      class="sidebar-link gap-3 px-3 py-2 {active ? 'sidebar-nav-active' : ''}"
    >
      <span class="flex h-5 w-5 shrink-0 items-center justify-center">
        {#if IconComponent}
          <IconComponent class="h-[17px] w-[17px]" strokeWidth={1.75} />
        {/if}
      </span>
      <span class="truncate">{item.label}</span>
      {@render licenseLock(item)}
    </a>
  {/snippet}

  {#snippet collapsedSectionFlyout(sectionKey: string)}
    {@const sectionLabel = flyoutSectionLabel(sectionKey)}
    {@const subsections = subsectionKeysForSection(sectionKey)}
    <div
      class="app-sidebar sidebar-flyout fixed z-50 min-w-[232px] max-w-[288px] rounded-xl border border-[var(--sb-border)] px-2 py-2"
      style="left: calc(var(--sidebar-collapsed-width) + 0.25rem); top: {flyoutAnchorTop}px"
      role="menu"
      aria-label={sectionLabel ?? undefined}
    >
      {#if sectionLabel}
        <div class="sidebar-section-label px-3 pb-2 pt-1">{sectionLabel}</div>
      {/if}
      {#if subsections}
        {@const subKeys = new Set(subsections.map((sub) => sub.key))}
        {@const ungrouped = visibleSectionItems(sectionKey).filter(
          (item) => !item.subsection || !subKeys.has(item.subsection),
        )}
        {#each ungrouped as item (item.href)}
          {@render flyoutNavLink(item)}
        {/each}
        {#each subsections as sub (sub.key)}
          {@const items = visibleSubsectionItems(sectionKey, sub.key)}
          {#if items.length > 0}
            <div
              class="sidebar-group-label px-3 pb-1 pt-3"
              title={"description" in sub && typeof sub.description === "string" ? sub.description : undefined}
            >
              {sub.label}
            </div>
            {#each items as item (item.href)}
              {@render flyoutNavLink(item)}
            {/each}
          {/if}
        {/each}
      {:else}
        {#each visibleSectionItems(sectionKey) as item (item.href)}
          {@render flyoutNavLink(item)}
        {/each}
      {/if}
    </div>
  {/snippet}

  {#snippet navLink(item: SidebarNavItem, showLabel: boolean, nested = false)}
    {@const active = isActive(item.href, page.url.pathname)}
    {@const IconComponent = resolveSidebarIcon(item.icon)}
    <a
      href={item.href}
      aria-current={active ? "page" : undefined}
      class="sidebar-link {showLabel ? `gap-3 py-[7px] ${nested ? 'pl-5 pr-3' : 'px-3'}` : 'sidebar-collapsed-control'}
        {active ? 'sidebar-nav-active' : ''}"
      title={!showLabel ? item.label : undefined}
      aria-label={!showLabel ? item.label : undefined}
    >
      <span class="flex shrink-0 items-center justify-center {showLabel ? 'h-5 w-5' : 'h-6 w-6'}">
        {#if IconComponent}
          <IconComponent class={showLabel ? "h-[17px] w-[17px]" : "h-5 w-5"} strokeWidth={1.75} />
        {/if}
      </span>
      {#if showLabel}
        <span class="truncate">{item.label}</span>
        {@render licenseLock(item)}
      {/if}
    </a>
  {/snippet}

  {#snippet subsectionGroup(section: string, subs: ReadonlyArray<{ key: string; label: string }>)}
    {#each subs as sub (sub.key)}
      {@const items = visibleSubsectionItems(section, sub.key)}
      {#if items.length > 0}
        {@const storageKey = subsectionStorageKey(section, sub.key)}
        {@const domId = subsectionDomId(storageKey)}
        {@const expanded = expandedSubs[storageKey] === true}
        <div>
          <button
            type="button"
            onclick={() => toggleSubsection(storageKey)}
            aria-expanded={expanded}
            aria-controls={domId}
            class="sidebar-link sidebar-group-label w-full gap-2 px-3 py-1.5"
          >
            <span class="min-w-0 flex-1 truncate text-left">{sub.label}</span>
            <ChevronDown
              class="h-3.5 w-3.5 shrink-0 transition-transform duration-200 {expanded ? 'rotate-180' : ''}"
              strokeWidth={2}
            />
          </button>
          {#if expanded}
            <div id={domId} role="group" aria-label="{sub.label} navigation" class="space-y-px">
              {#each items as item (item.href)}
                {@render navLink(item, true, true)}
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    {/each}
  {/snippet}

  <nav
    class="sidebar-scroll flex-1 overflow-y-auto overflow-x-hidden px-2 pb-4 pt-2
      {sidebar.effectivelyExpanded ? 'space-y-4' : 'sidebar-collapsed-rail sidebar-scroll-collapsed'}"
  >
    {#each sidebarSections as section (section.key)}
      {@const sectionKey = sectionStorageKey(section.key)}
      {@const sectionExpanded = section.label ? isSectionExpanded(expandedSubs, sectionKey) : true}
      {@const subsections = subsectionKeysForSection(section.key)}
      <div class={sidebar.effectivelyExpanded ? undefined : 'sidebar-collapsed-rail'}>
        {#if section.label && sidebar.effectivelyExpanded}
          <button
            type="button"
            onclick={() => toggleSection(section.key)}
            aria-expanded={sectionExpanded}
            aria-controls={sectionDomId(section.key)}
            class="group flex w-full items-center gap-2 rounded-md px-3 pb-1.5 pt-1 text-left"
          >
            <span class="sidebar-section-label min-w-0 flex-1 truncate group-hover:text-[var(--sb-text-strong)]">
              {section.label}
            </span>
            <ChevronDown
              class="h-3.5 w-3.5 shrink-0 text-[var(--sb-heading)] transition-transform duration-200 {sectionExpanded ? 'rotate-180' : ''}"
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
            class="sidebar-collapsed-control sidebar-link {sectionActive ? 'sidebar-nav-active' : ''}"
            title={section.label}
            aria-label={section.label}
          >
            {#if SectionIcon}
              <SectionIcon class="h-5 w-5" strokeWidth={1.75} />
            {/if}
          </button>
        {/if}

        {#if sidebar.effectivelyExpanded && sectionExpanded}
          <div
            id={section.label ? sectionDomId(section.key) : undefined}
            role={section.label ? "group" : undefined}
            aria-label={section.label ?? undefined}
            class="space-y-px"
          >
            {#if subsections}
              {@const subKeys = new Set(subsections.map((sub) => sub.key))}
              {#each visibleSectionItems(section.key).filter((item) => !item.subsection || !subKeys.has(item.subsection)) as item (item.href)}
                {@render navLink(item, true)}
              {/each}
              {@render subsectionGroup(section.key, subsections)}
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

  {#if showGettingStartedNav}
    <div class="shrink-0 border-t border-[var(--sb-border)] p-2 {sidebar.effectivelyExpanded ? '' : 'sidebar-collapsed-rail'}">
      {#if sidebar.effectivelyExpanded}
        <a
          href="/getting-started"
          aria-current={gettingStartedActive ? "page" : undefined}
          class="sidebar-link flex-col items-stretch gap-2 px-3 py-2.5 {gettingStartedActive ? 'sidebar-nav-active' : ''}"
        >
          <span class="flex items-center gap-3">
            <Rocket class="h-[17px] w-[17px] shrink-0 text-[var(--ellmgate-primary)]" strokeWidth={1.75} />
            <span class="truncate">{gettingStartedLabel}</span>
            {#if setupProgress && setupProgress.total > 0}
              <span class="ml-auto font-mono text-[11px] text-[var(--sb-muted)]">
                {setupProgress.complete}/{setupProgress.total}
              </span>
            {/if}
          </span>
          {#if setupProgress && setupProgress.total > 0}
            <span
              class="sidebar-progress"
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin="0"
              aria-valuemax={setupProgress.total}
              aria-valuenow={setupProgress.complete}
            >
              <span style="width: {setupPercent}%"></span>
            </span>
          {/if}
        </a>
      {:else}
        <a
          href="/getting-started"
          aria-current={gettingStartedActive ? "page" : undefined}
          class="sidebar-collapsed-control sidebar-link {gettingStartedActive ? 'sidebar-nav-active' : ''}"
          title={gettingStartedLabel}
          aria-label={gettingStartedLabel}
        >
          <Rocket class="h-5 w-5 text-[var(--ellmgate-primary)]" strokeWidth={1.75} />
        </a>
      {/if}
    </div>
  {/if}
</aside>

<button
  type="button"
  onclick={toggleSidebar}
  class="sidebar-toggle-tab"
  data-expanded={sidebar.effectivelyExpanded}
  style="left: {sidebarDisplayWidth}"
  title={sidebar.effectivelyExpanded ? "Collapse sidebar (Ctrl+\\)" : "Expand sidebar (Ctrl+\\)"}
  aria-label={sidebar.effectivelyExpanded ? "Collapse sidebar" : "Expand sidebar"}
  aria-expanded={sidebar.effectivelyExpanded}
>
  <ChevronLeft class="sidebar-toggle-icon" strokeWidth={2.25} />
</button>
