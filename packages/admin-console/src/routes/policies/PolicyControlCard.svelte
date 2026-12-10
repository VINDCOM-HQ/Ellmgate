<script lang="ts">
  import { Trash2, Plus, X } from "@lucide/svelte"
  import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
  import { bundleMembers, paramDefinition, paramProblem } from "#lib/policy-controls/controls-view.ts"
  import { controlScopeLabel } from "#lib/policy-controls/surface-view.ts"

  type StoredControl = PolicyCapabilities.PolicyControl
  type TrustedProgram = PolicyCapabilities.TrustedProgram

  let {
    control,
    onremove,
    onparam,
  }: {
    control: StoredControl
    onremove: () => void
    onparam: (name: string, value: unknown) => void
  } = $props()

  const entry = $derived(PolicyCapabilities.controlOf(control.id))
  const members = $derived(bundleMembers(control.id))
  const problem = $derived(paramProblem(control))
  const closes = $derived(entry?.kind === "capability_deny" || entry?.kind === "capability_ask" || entry?.kind === "bundle")
  const scope = $derived(controlScopeLabel(control.id))

  function stringsOf(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
  }

  function programsOf(value: unknown): TrustedProgram[] {
    if (!Array.isArray(value)) return []
    return value.filter(
      (item): item is TrustedProgram =>
        typeof item === "object" &&
        item !== null &&
        "name" in item &&
        "pathGlob" in item &&
        typeof item.name === "string" &&
        typeof item.pathGlob === "string",
    )
  }

  function toggleGroup(group: string) {
    const groups = stringsOf(control.params.groups)
    onparam("groups", groups.includes(group) ? groups.filter((id) => id !== group) : [...groups, group])
  }

  function setProgram(index: number, field: keyof TrustedProgram, value: string) {
    const programs = programsOf(control.params.trustedPrograms)
    onparam(
      "trustedPrograms",
      programs.map((program, at) => (at === index ? { ...program, [field]: value } : program)),
    )
  }

  function addProgram() {
    onparam("trustedPrograms", [...programsOf(control.params.trustedPrograms), { name: "", pathGlob: "" }])
  }

  function removeProgram(index: number) {
    onparam(
      "trustedPrograms",
      programsOf(control.params.trustedPrograms).filter((_, at) => at !== index),
    )
  }

  function setTools(text: string) {
    onparam(
      "readOnlyTools",
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    )
  }
</script>

<article class="rounded-xl border border-[var(--ellmgate-border)] bg-[var(--ellmgate-surface)] p-4 space-y-3" data-control={control.id}>
  <div class="flex items-start justify-between gap-3">
    <div class="min-w-0">
      <div class="flex flex-wrap items-center gap-2">
        <h4 class="text-sm font-semibold text-[var(--ellmgate-text)]">{entry?.label ?? control.id}</h4>
        <span class="badge badge-blue font-mono" title="Control version">v{control.version}</span>
        {#if entry?.action === "ask"}
          <span class="badge badge-amber">Asks</span>
        {:else}
          <span class="badge badge-red">Denies</span>
        {/if}
      </div>
      <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">{entry?.description ?? ""}</p>
      {#if scope}
        <p class="mt-1 text-xs font-medium text-[var(--ellmgate-text-secondary)]" data-scope={control.id}>{scope}</p>
      {/if}
    </div>
    <button
      type="button"
      class="icon-btn-destructive shrink-0"
      aria-label="Remove {entry?.label ?? control.id}"
      title="Remove {entry?.label ?? control.id}"
      onclick={onremove}
    >
      <Trash2 class="h-4 w-4" strokeWidth={1.75} />
    </button>
  </div>

  {#each entry?.params ?? [] as name (name)}
    {@const definition = paramDefinition(name)}
    <div class="space-y-1.5">
      <span class="block text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">{definition?.label ?? name}</span>
      {#if name === "groups"}
        <div class="flex flex-wrap gap-1.5" role="group" aria-label={definition?.label ?? name}>
          {#each PolicyCapabilities.SENSITIVE_FILES as file (file.id)}
            {@const chosen = stringsOf(control.params.groups).includes(file.id)}
            <button
              type="button"
              class="chip-toggle {chosen ? 'chip-toggle-active' : ''}"
              aria-pressed={chosen}
              title={file.description}
              onclick={() => toggleGroup(file.id)}
            >
              {file.label} <span class="font-mono">{file.pathPattern}</span>
            </button>
          {/each}
        </div>
      {:else if name === "trustedPrograms"}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">{definition?.description ?? ""}</p>
        {#each programsOf(control.params.trustedPrograms) as program, index (index)}
          <div class="grid grid-cols-[1fr_2fr_auto] items-center gap-2">
            <input
              class="input-field font-mono"
              aria-label="Program name"
              placeholder="e.g. rm"
              value={program.name}
              oninput={(event) => setProgram(index, "name", event.currentTarget.value)}
            />
            <input
              class="input-field font-mono"
              aria-label="Resolved path glob"
              placeholder="e.g. /usr/bin/rm"
              value={program.pathGlob}
              oninput={(event) => setProgram(index, "pathGlob", event.currentTarget.value)}
            />
            <button type="button" class="btn-ghost p-1.5" aria-label="Remove trusted program" title="Remove trusted program" onclick={() => removeProgram(index)}>
              <X class="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        {/each}
        <button type="button" class="btn-ghost inline-flex items-center gap-1.5" onclick={addProgram}>
          <Plus class="h-4 w-4" strokeWidth={1.75} /> Add trusted program
        </button>
      {:else if name === "readOnlyTools"}
        <p class="text-xs text-[var(--ellmgate-text-secondary)]">{definition?.description ?? ""} One tool name per line.</p>
        <textarea
          class="input-field font-mono"
          rows="3"
          aria-label={definition?.label ?? name}
          value={stringsOf(control.params.readOnlyTools).join("\n")}
          onchange={(event) => setTools(event.currentTarget.value)}
        ></textarea>
      {/if}
    </div>
  {/each}

  {#if problem}
    <p class="text-xs font-medium text-[var(--ellmgate-error)]" role="alert">{problem}</p>
  {/if}

  <details class="group">
    <summary class="cursor-pointer select-none text-xs font-medium text-[var(--ellmgate-text-secondary)] hover:text-[var(--ellmgate-text)]">What this covers</summary>
    <ul class="mt-2 list-disc space-y-1 pl-5 text-xs text-[var(--ellmgate-text-secondary)]">
      {#each entry?.covers ?? [] as line (line)}
        <li>{line}</li>
      {/each}
      {#if members.length > 0}
        <li>Includes: {members.join(", ")}</li>
      {/if}
      {#if closes}
        <li>{PolicyCapabilities.CLOSURE.description}</li>
      {/if}
    </ul>
  </details>
</article>
