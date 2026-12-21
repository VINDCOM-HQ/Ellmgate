<script lang="ts">
  import type { Snippet } from "svelte"

  let { title, backHref, content, footer, sections = [], description = "Review the configuration, then save your changes.", dirty = false }: {
    title: string
    backHref: string
    content: Snippet<[string]>
    footer: Snippet
    sections?: { id: string; label: string }[]
    description?: string
    dirty?: boolean
  } = $props()

  let chosenSection = $state("")
  const activeSection = $derived(sections.some((section) => section.id === chosenSection) ? chosenSection : (sections[0]?.id ?? ""))
  const activeLabel = $derived(sections.find((section) => section.id === activeSection)?.label ?? "")

  function showSectionHolding(target: EventTarget | null) {
    if (!(target instanceof Element)) return
    const holder = target.closest("[data-section]")
    const id = holder?.getAttribute("data-section")
    if (id && sections.some((section) => section.id === id)) chosenSection = id
  }
</script>

<div class="configuration-editor w-full min-w-0 space-y-6 pb-6">
  <header class="flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0 space-y-1.5">
      <a href={backHref} class="text-sm text-[var(--ellmgate-text-secondary)] underline-offset-4 hover:text-[var(--ellmgate-text)] hover:underline">Back</a>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">{title}</h1>
      <p class="max-w-3xl text-sm text-[var(--ellmgate-text-secondary)]">{description}</p>
    </div>
    {#if dirty}<span role="status" class="badge badge-amber">Unsaved changes</span>{/if}
  </header>
  <div class={sections.length > 0 ? "grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)]" : "min-w-0"}>
    {#if sections.length > 0}
      <nav aria-label="Configuration sections" class="section-nav">
        {#each sections as section (section.id)}
          <button type="button" class="section-nav-item" aria-current={activeSection === section.id ? "page" : undefined} onclick={() => { chosenSection = section.id }}>{section.label}</button>
        {/each}
      </nav>
    {/if}
    <div class="min-w-0 space-y-6" oninvalidcapture={(event) => showSectionHolding(event.target)}>
      {#if activeLabel}<h2 class="text-lg font-semibold text-[var(--ellmgate-text)]">{activeLabel}</h2>{/if}
      <div class="card min-w-0">{@render content(activeSection)}</div>
      <div class="rounded-lg border border-[var(--border)] bg-[var(--card)]">{@render footer()}</div>
    </div>
  </div>
</div>
