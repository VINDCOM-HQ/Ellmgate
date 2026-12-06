<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import PanelSkeleton from "#lib/components/PanelSkeleton.svelte"
  import Toggle from "#lib/components/Toggle.svelte"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { X, Plus } from "@lucide/svelte"
  import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"
  import {
    CHARACTER_CHIPS,
    FORMALITY_OPTIONS,
    INITIAL_FORM,
    PHRASE_CHIPS,
    SPELLING_OPTIONS,
    addCustomCharacter,
    addCustomPhrase,
    buildLanguagePolicyUpdate,
    cleanupExample,
    formFromPolicy,
    isCleanedAutomatically,
    isFormValid,
    promptPreview,
    removeEntry,
    styleGuideCounter,
    toggleEntry,
    validateLanguageTag,
    type LanguageStyleForm,
  } from "#lib/components/language-style/language-style-form.ts"

  let form: LanguageStyleForm = $state(INITIAL_FORM)
  let loading = $state(true)
  let saving = $state(false)
  let configured = $state(false)
  let customCharacter = $state("")
  let customPhrase = $state("")
  let characterError: string | null = $state(null)
  let phraseError: string | null = $state(null)

  const isAdmin = $derived(page.data.permissionFlags?.manage_ai === true)
  const languageError = $derived(validateLanguageTag(form.language))
  const languageName = $derived(LanguagePolicy.describeLanguage(form.language.trim()))
  const counter = $derived(styleGuideCounter(form.styleGuide))
  const preview = $derived(promptPreview(form))
  const example = $derived(cleanupExample(form))
  const canSave = $derived(isAdmin && !saving && isFormValid(form))
  const promptOnlyCharacters = $derived(form.forbiddenCharacters.filter((c) => !isCleanedAutomatically(c)))

  function applyPolicy(data: LanguagePolicy.Managed & { configured?: boolean }) {
    form = formFromPolicy(LanguagePolicy.Managed.parse(data))
    configured = data.configured === true
  }

  onMount(async () => {
    try {
      const response = await consoleFetch("/api/v1/language-policy")
      if (response.ok) {
        const body = await response.json()
        if (body.data) applyPolicy(body.data)
      } else {
        addToast("Failed to load the language and style policy.", "error")
      }
    } catch {
      addToast("Failed to load the language and style policy.", "error")
    } finally {
      loading = false
    }
  })

  function update(patch: Partial<LanguageStyleForm>) {
    form = { ...form, ...patch }
  }

  function addCharacter() {
    const result = addCustomCharacter(form.forbiddenCharacters, customCharacter)
    characterError = result.error
    if (!result.error) {
      update({ forbiddenCharacters: result.entries })
      customCharacter = ""
    }
  }

  function addPhrase() {
    const result = addCustomPhrase(form.forbiddenPhrases, customPhrase)
    phraseError = result.error
    if (!result.error) {
      update({ forbiddenPhrases: result.entries })
      customPhrase = ""
    }
  }

  async function handleSave() {
    if (!canSave) return
    saving = true
    try {
      const response = await consoleFetch("/api/v1/language-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildLanguagePolicyUpdate(form)),
      })
      if (response.ok) {
        const body = await response.json()
        applyPolicy(body.data)
        addToast("Language and style policy saved. The gateway applies it within 30 seconds.")
      } else {
        const errorBody = await response.json().catch(() => null)
        addToast(errorMessageOf(errorBody, "Failed to save the language and style policy."), "error")
      }
    } catch {
      addToast("Failed to save the language and style policy.", "error")
    } finally {
      saving = false
    }
  }
</script>

<svelte:head>
  <title>Language & Style - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<datalist id="language-style-languages">
  {#each LanguagePolicy.COMMON_LANGUAGES as option (option.tag)}
    <option value={option.tag}>{option.name}</option>
  {/each}
</datalist>

<div class="space-y-6">
  <div>
    <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Language & Style</h1>
    <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">
      Set the language, spelling, tone and wording rules the AI follows in every response, in every app your people use.
    </p>
  </div>

  {#if loading}
    <PanelSkeleton />
  {:else}
    {#if !isAdmin}
      <div class="alert-warning rounded-lg border px-4 py-3 text-sm" data-testid="language-style-read-only">
        You can view this policy. Only administrators can change it.
      </div>
    {/if}

    <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
      <div class="space-y-6 min-w-0">
        <div class="card p-6">
          <div class="flex items-start justify-between gap-4">
            <div>
              <div class="flex items-center gap-2">
                <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Apply a language and style policy</h2>
                {#if form.enabled}
                  <span class="badge badge-green">On</span>
                {:else}
                  <span class="badge badge-gray">Off</span>
                {/if}
              </div>
              <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">
                When on, the gateway adds these rules to every AI request and tidies forbidden characters out of the AI's replies. When off, nothing is added or changed.
              </p>
              {#if !configured}
                <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-2">No policy has been saved yet.</p>
              {/if}
            </div>
            {#if isAdmin}
              <Toggle checked={form.enabled} label="Apply a language and style policy" onchange={(checked) => update({ enabled: checked })} />
            {/if}
          </div>
        </div>

        <div class="card p-6 space-y-5">
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Language and spelling</h2>
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="space-y-1.5">
              <label for="language-style-language" class="text-sm font-medium text-[var(--ellmgate-text)]">Language</label>
              {#if isAdmin}
                <input
                  id="language-style-language"
                  class="input-field w-full"
                  list="language-style-languages"
                  value={form.language}
                  oninput={(event) => update({ language: event.currentTarget.value })}
                  placeholder="en-AU"
                  autocomplete="off"
                  aria-invalid={languageError !== null}
                  aria-describedby="language-style-language-help"
                />
              {:else}
                <p id="language-style-language" class="text-sm text-[var(--ellmgate-text)]">{form.language}</p>
              {/if}
              <p id="language-style-language-help" class="text-xs {languageError ? 'text-[var(--ellmgate-error)]' : 'text-[var(--ellmgate-text-secondary)]'}">
                {languageError ?? `${languageName}. Pick a common language or type any BCP 47 tag.`}
              </p>
            </div>
            <div class="space-y-1.5">
              <label for="language-style-spelling" class="text-sm font-medium text-[var(--ellmgate-text)]">Spelling</label>
              {#if isAdmin}
                <select
                  id="language-style-spelling"
                  class="select-field w-full"
                  value={form.spelling}
                  onchange={(event) => update({ spelling: event.currentTarget.value as LanguageStyleForm["spelling"] })}
                >
                  {#each SPELLING_OPTIONS as option (option.value)}
                    <option value={option.value}>{option.label}</option>
                  {/each}
                </select>
              {:else}
                <p id="language-style-spelling" class="text-sm text-[var(--ellmgate-text)]">
                  {SPELLING_OPTIONS.find((option) => option.value === form.spelling)?.label}
                </p>
              {/if}
              <p class="text-xs text-[var(--ellmgate-text-secondary)]">
                The AI uses {LanguagePolicy.describeSpelling(form.spelling === "follow" ? undefined : form.spelling, form.language.trim())} spelling.
              </p>
            </div>
          </div>

          <fieldset class="space-y-2">
            <legend class="text-sm font-medium text-[var(--ellmgate-text)]">Formality</legend>
            <div class="grid gap-3 sm:grid-cols-3">
              {#each FORMALITY_OPTIONS as option (option.value)}
                <button
                  type="button"
                  class="rounded-lg border-2 p-3 text-left transition-all {form.formality === option.value ? 'border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_8%,transparent)]' : 'border-[var(--ellmgate-border)] hover:border-[var(--ring)]'}"
                  aria-pressed={form.formality === option.value}
                  disabled={!isAdmin}
                  onclick={() => update({ formality: option.value })}
                >
                  <div class="text-sm font-semibold text-[var(--ellmgate-text)]">{option.label}</div>
                  <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">{option.help}</p>
                </button>
              {/each}
            </div>
          </fieldset>
        </div>

        <div class="card p-6 space-y-4">
          <div>
            <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Forbidden characters</h2>
            <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">
              The AI is told not to use these. The gateway also replaces them in the AI's prose automatically, never inside code.
            </p>
          </div>
          {#if isAdmin}
            <div class="flex flex-wrap gap-2" role="group" aria-label="Common characters">
              {#each CHARACTER_CHIPS as chip (chip.character)}
                {@const selected = form.forbiddenCharacters.includes(chip.character)}
                <button
                  type="button"
                  class="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition-all {selected ? 'border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_10%,transparent)] text-[var(--ellmgate-text)]' : 'border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)] hover:border-[var(--ring)]'}"
                  aria-pressed={selected}
                  onclick={() => update({ forbiddenCharacters: toggleEntry(form.forbiddenCharacters, chip.character) })}
                >
                  <span class="font-mono text-base leading-none text-[var(--ellmgate-text)]">{chip.character}</span>
                  <span>{chip.label}</span>
                </button>
              {/each}
            </div>
            <div class="flex gap-2">
              <input
                class="input-field flex-1"
                bind:value={customCharacter}
                placeholder="Another character, for example ★"
                aria-label="Custom forbidden character"
                onkeydown={(event) => { if (event.key === "Enter") addCharacter() }}
              />
              <button type="button" class="btn-secondary" onclick={addCharacter}><Plus class="h-4 w-4" />Add</button>
            </div>
            {#if characterError}
              <p class="text-xs text-[var(--ellmgate-error)]">{characterError}</p>
            {/if}
          {/if}
          {#if form.forbiddenCharacters.length > 0}
            <ul class="flex flex-wrap gap-2" aria-label="Forbidden characters">
              {#each form.forbiddenCharacters as character (character)}
                <li class="badge badge-red inline-flex items-center gap-1.5">
                  <span class="font-mono">{character}</span>
                  <span>{LanguagePolicy.characterLabel(character)}</span>
                  {#if isAdmin}
                    <button
                      type="button"
                      aria-label="Remove {LanguagePolicy.characterLabel(character)}"
                      onclick={() => update({ forbiddenCharacters: removeEntry(form.forbiddenCharacters, character) })}
                    >
                      <X class="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  {/if}
                </li>
              {/each}
            </ul>
          {:else}
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">No characters are forbidden.</p>
          {/if}
          {#if promptOnlyCharacters.length > 0}
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">
              Entries longer than one character ({promptOnlyCharacters.join(", ")}) are passed to the AI as instructions only and are not cleaned automatically.
            </p>
          {/if}
        </div>

        <div class="card p-6 space-y-4">
          <div>
            <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">Forbidden words and phrases</h2>
            <p class="text-sm text-[var(--ellmgate-text-secondary)] mt-0.5">
              The AI is told to avoid these and rewrite naturally. They are instructions only: the gateway does not change words in replies.
            </p>
          </div>
          {#if isAdmin}
            <div class="flex flex-wrap gap-2" role="group" aria-label="Common phrases">
              {#each PHRASE_CHIPS as phrase (phrase)}
                {@const selected = form.forbiddenPhrases.includes(phrase)}
                <button
                  type="button"
                  class="rounded-full border px-3 py-1 text-sm transition-all {selected ? 'border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_10%,transparent)] text-[var(--ellmgate-text)]' : 'border-[var(--ellmgate-border)] text-[var(--ellmgate-text-secondary)] hover:border-[var(--ring)]'}"
                  aria-pressed={selected}
                  onclick={() => update({ forbiddenPhrases: toggleEntry(form.forbiddenPhrases, phrase) })}
                >
                  {phrase}
                </button>
              {/each}
            </div>
            <div class="flex gap-2">
              <input
                class="input-field flex-1"
                bind:value={customPhrase}
                placeholder="Another word or phrase"
                aria-label="Custom forbidden phrase"
                onkeydown={(event) => { if (event.key === "Enter") addPhrase() }}
              />
              <button type="button" class="btn-secondary" onclick={addPhrase}><Plus class="h-4 w-4" />Add</button>
            </div>
            {#if phraseError}
              <p class="text-xs text-[var(--ellmgate-error)]">{phraseError}</p>
            {/if}
          {/if}
          {#if form.forbiddenPhrases.length > 0}
            <ul class="flex flex-wrap gap-2" aria-label="Forbidden phrases">
              {#each form.forbiddenPhrases as phrase (phrase)}
                <li class="badge badge-red inline-flex items-center gap-1.5">
                  <span>{phrase}</span>
                  {#if isAdmin}
                    <button
                      type="button"
                      aria-label="Remove {phrase}"
                      onclick={() => update({ forbiddenPhrases: removeEntry(form.forbiddenPhrases, phrase) })}
                    >
                      <X class="h-3.5 w-3.5" strokeWidth={2} />
                    </button>
                  {/if}
                </li>
              {/each}
            </ul>
          {:else}
            <p class="text-sm text-[var(--ellmgate-text-secondary)]">No words or phrases are forbidden.</p>
          {/if}
        </div>

        <div class="card p-6 space-y-3">
          <div class="flex items-baseline justify-between gap-4">
            <label for="language-style-guide" class="text-lg font-medium text-[var(--ellmgate-text)]">Style guide</label>
            <span class="text-xs tabular-nums {counter.over ? 'text-[var(--ellmgate-error)]' : 'text-[var(--ellmgate-text-secondary)]'}">{counter.label}</span>
          </div>
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">Anything else the AI should follow, in your own words. For example: "Use short sentences. Prefer active voice."</p>
          {#if isAdmin}
            <textarea
              id="language-style-guide"
              class="input-field w-full min-h-40 font-mono text-sm"
              value={form.styleGuide}
              oninput={(event) => update({ styleGuide: event.currentTarget.value })}
              aria-invalid={counter.over}
            ></textarea>
          {:else if form.styleGuide.trim().length > 0}
            <pre id="language-style-guide" class="whitespace-pre-wrap rounded-lg border border-[var(--ellmgate-border)] bg-[var(--muted)] p-3 text-sm text-[var(--ellmgate-text)]">{form.styleGuide}</pre>
          {:else}
            <p id="language-style-guide" class="text-sm text-[var(--ellmgate-text-secondary)]">No style guide.</p>
          {/if}
        </div>

        {#if isAdmin}
          <div class="flex justify-end">
            <button class="btn-primary" onclick={handleSave} disabled={!canSave}>
              {saving ? "Saving..." : "Save policy"}
            </button>
          </div>
        {/if}
      </div>

      <aside class="space-y-6 min-w-0 lg:sticky lg:top-6 lg:self-start">
        <div class="card p-6 space-y-3" data-testid="language-style-preview">
          <div class="flex items-center justify-between gap-2">
            <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">What the AI receives</h2>
            {#if !form.enabled}
              <span class="badge badge-gray">Not sent while off</span>
            {/if}
          </div>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">The exact instructions the gateway adds to every request, immediately before your organisation's Instructions.</p>
          <pre class="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--ellmgate-border)] bg-[var(--muted)] p-3 font-mono text-xs text-[var(--ellmgate-text)]">{preview}</pre>
        </div>

        <div class="card p-6 space-y-3">
          <h2 class="text-lg font-medium text-[var(--ellmgate-text)]">What the gateway also does</h2>
          <ul class="list-disc space-y-1.5 pl-5 text-sm text-[var(--ellmgate-text-secondary)]">
            <li>Forbidden characters are cleaned from the AI's prose automatically, as the reply streams.</li>
            <li>Code is never changed: fenced code blocks, inline code, tool calls and the AI's reasoning are left exactly as written.</li>
            <li>Forbidden words and phrases are instructions only.</li>
          </ul>
          {#if form.forbiddenCharacters.length > 0}
            <div class="space-y-2">
              <div class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Before</div>
              <pre class="whitespace-pre-wrap rounded-lg border border-[var(--ellmgate-border)] bg-[var(--muted)] p-3 font-mono text-xs text-[var(--ellmgate-text)]">{example.before}</pre>
              <div class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">After</div>
              <pre class="whitespace-pre-wrap rounded-lg border border-[var(--ellmgate-border)] bg-[var(--muted)] p-3 font-mono text-xs text-[var(--ellmgate-text)]" data-testid="language-style-cleanup-after">{example.after}</pre>
            </div>
          {/if}
        </div>
      </aside>
    </div>
  {/if}
</div>
