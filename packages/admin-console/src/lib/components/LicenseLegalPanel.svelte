<script lang="ts">
  import DOMPurify, { type Config } from "dompurify"
  import { marked } from "marked"
  import { ArrowLeft, BookOpen, Building2, ExternalLink, FileText, Scale, Shield, X } from "@lucide/svelte"
  import type { EllmgateLicenceDocument, EllmgateSoftwareLicenceModel } from "#lib/ellmgate-licence-types.ts"

  marked.setOptions({ gfm: true, breaks: true })

  const sanitizeConfig: Config = {
    USE_PROFILES: { html: true },
    SANITIZE_NAMED_PROPS: true,
    SANITIZE_DOM: true,
    FORBID_TAGS: ["style", "iframe", "object", "embed", "form", "link", "base"],
    FORBID_CONTENTS: ["style", "script"],
    FORBID_ATTR: ["formaction", "srcdoc"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|#|\/(?!\/))/i,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  }

  let {
    model,
    documents,
    open = $bindable(false),
  }: {
    model: EllmgateSoftwareLicenceModel
    documents: EllmgateLicenceDocument[]
    open?: boolean
  } = $props()

  let activeDocumentId = $state<string | null>(null)

  const activeDocument = $derived(
    documents.find((document) => document.id === activeDocumentId) ?? null,
  )

  const showingDocument = $derived(activeDocumentId !== null)

  const documentHtml = $derived.by(() => {
    const markdown = activeDocument?.markdown?.trim() ?? ""
    if (!markdown) return ""
    if (typeof window === "undefined" || !DOMPurify.isSupported) return ""
    const parsed = marked.parse(markdown)
    return DOMPurify.sanitize(typeof parsed === "string" ? parsed : "", sanitizeConfig)
  })

  function openDocument(id: string): void {
    activeDocumentId = id
  }

  function backToOverview(): void {
    activeDocumentId = null
  }

  function closeModal(): void {
    activeDocumentId = null
    open = false
  }
</script>

{#if open}
<div
  class="overlay-backdrop z-50 flex items-center justify-center"
  role="dialog"
  tabindex="-1"
  aria-modal="true"
  aria-labelledby="software-licence-title"
  onkeydown={(event) => {
    if (event.key === "Escape") {
      if (showingDocument) {
        backToOverview()
        return
      }
      closeModal()
    }
  }}
>
  <button
    type="button"
    class="absolute inset-0 z-0 cursor-default border-none bg-transparent"
    onclick={closeModal}
    tabindex="-1"
    aria-label="Close software licence"
  ></button>
  <div class="card relative z-10 mx-4 flex max-h-[90vh] w-full max-w-4xl flex-col shadow-2xl">
    <div class="flex items-center justify-between border-b px-6 py-4" style="border-color: var(--ellmgate-border)">
      <div class="flex min-w-0 items-center gap-3">
        {#if showingDocument}
          <button type="button" class="btn-ghost p-1.5" onclick={backToOverview} aria-label="Back to software licence overview">
            <ArrowLeft class="h-5 w-5" />
          </button>
        {:else}
          <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]">
            <Scale class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" />
          </div>
        {/if}
        <h2 id="software-licence-title" class="truncate text-lg font-semibold text-[var(--ellmgate-text)]">
          {showingDocument && activeDocument ? activeDocument.title : "Software licence"}
        </h2>
      </div>
      <button type="button" class="btn-ghost p-1.5" onclick={closeModal} aria-label="Close">
        <X class="h-5 w-5" />
      </button>
    </div>

    <div class="overflow-y-auto px-6 py-5">
      {#if showingDocument && activeDocument}
        {#if documentHtml}
          <div class="console-assistant-markdown max-w-none text-sm">{@html documentHtml}</div>
        {:else}
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Licence document unavailable.</p>
        {/if}
      {:else}
        <div class="space-y-5">
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">{model.modelDescription}</p>

          <div class="flex flex-wrap items-center gap-2">
            <span class="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              {model.modelName}
            </span>
            <span class="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
              © {model.copyrightYears} {model.licensor}
            </span>
          </div>

          <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {#each documents as document (document.id)}
              <div class="rounded-lg border border-slate-200 p-4 dark:border-slate-700/50">
                <div class="flex items-start gap-3">
                  <div
                    class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg {document.id === 'enterprise'
                      ? 'bg-[color-mix(in_srgb,var(--ellmgate-accent)_14%,transparent)]'
                      : 'bg-blue-100 dark:bg-blue-500/15'}"
                  >
                    {#if document.id === "enterprise"}
                      <Building2 class="h-4 w-4 text-[var(--ellmgate-accent)]" />
                    {:else}
                      <BookOpen class="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    {/if}
                  </div>
                  <div class="min-w-0 flex-1">
                    <h3 class="font-medium text-[var(--ellmgate-text)]">{document.title}</h3>
                    <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">{document.summary}</p>
                    <div class="mt-3 flex flex-wrap gap-2">
                      <button type="button" class="btn-secondary inline-flex items-center gap-1.5" onclick={() => openDocument(document.id)}>
                        <FileText class="h-3.5 w-3.5" />
                        View full licence
                      </button>
                      <a
                        href={document.publicPath}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="btn-ghost inline-flex items-center gap-1.5"
                      >
                        <ExternalLink class="h-3.5 w-3.5" />
                        Open raw file
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            {/each}
          </div>

          <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div>
              <h3 class="mb-2 flex items-center gap-2 text-sm font-semibold text-[var(--ellmgate-text)]">
                <Shield class="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Allowed without commercial agreement
              </h3>
              <ul class="space-y-1.5 text-sm text-[var(--ellmgate-text-secondary)]">
                {#each model.allowedUses as item}
                  <li class="flex gap-2">
                    <span class="text-emerald-600 dark:text-emerald-400">•</span>
                    <span>{item}</span>
                  </li>
                {/each}
              </ul>
            </div>
            <div>
              <h3 class="mb-2 flex items-center gap-2 text-sm font-semibold text-[var(--ellmgate-text)]">
                <Shield class="h-4 w-4 text-amber-600 dark:text-amber-400" />
                Requires Enterprise commercial agreement
              </h3>
              <ul class="space-y-1.5 text-sm text-[var(--ellmgate-text-secondary)]">
                {#each model.restrictedUses as item}
                  <li class="flex gap-2">
                    <span class="text-amber-600 dark:text-amber-400">•</span>
                    <span>{item}</span>
                  </li>
                {/each}
              </ul>
            </div>
          </div>

          <div class="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:bg-slate-800/50 dark:text-slate-300 space-y-2">
            <p><strong class="text-[var(--ellmgate-text)]">Community edition note:</strong> {model.editionNotes.community}</p>
            <p><strong class="text-[var(--ellmgate-text)]">Enterprise edition note:</strong> {model.editionNotes.enterprise}</p>
          </div>
        </div>
      {/if}
    </div>

    <div class="flex justify-end gap-2 border-t px-6 py-4" style="border-color: var(--ellmgate-border)">
      {#if showingDocument && activeDocument}
        <a
          href={activeDocument.publicPath}
          target="_blank"
          rel="noopener noreferrer"
          class="btn-ghost inline-flex items-center gap-2"
        >
          <ExternalLink class="h-4 w-4" />
          Open raw file
        </a>
      {/if}
      <button type="button" class="btn-primary" onclick={closeModal}>Close</button>
    </div>
  </div>
</div>
{/if}
