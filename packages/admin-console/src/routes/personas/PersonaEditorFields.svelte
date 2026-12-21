<script lang="ts">
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { X } from "@lucide/svelte"
  import type { PolicyRule } from "#lib/permission-rules.ts"
  import { POLICY_ACTION_OPTIONS, displayedAction, isPolicyAction, type PolicyAction } from "#lib/policy-actions.ts"
  import { emptyRule, isPersonaColor, type ModelEntry, type PersonaForm } from "./persona-form"
  import HarnessEditor from "./harness/HarnessEditor.svelte"
  import AvailabilityEditor from "./AvailabilityEditor.svelte"
  import { harnessForm, type HarnessForm, type HarnessIssue } from "./harness/harness-form"
  import { availabilityForm, EMPTY_TARGETS, type AvailabilityForm } from "#lib/personas/availability-form.ts"
  import type { PersonaEditorOptions } from "#lib/personas/editor-options.ts"

  let {
    form = $bindable(),
    selectedTools = $bindable(new Set<string>()),
    editingId,
    availableModels,
    toolAccessCategories,
    harness = $bindable(harnessForm(null)),
    availability = $bindable(availabilityForm(undefined)),
    options = { audience: EMPTY_TARGETS, knownTools: [], skills: [], agentNames: [], builtInHarnesses: [] },
    harnessIssues = [],
    harnessLockedReason = null,
  }: {
    form: PersonaForm
    selectedTools?: Set<string>
    editingId: string | null
    availableModels: ModelEntry[]
    toolAccessCategories: { id: string; label: string; description: string }[]
    harness?: HarnessForm
    availability?: AvailabilityForm
    options?: PersonaEditorOptions
    harnessIssues?: readonly HarnessIssue[]
    harnessLockedReason?: string | null
  } = $props()

  let section = $state("identity")
  const sections = [{ id: "identity", label: "Identity" }, { id: "models", label: "Models & routing" }, { id: "prompt", label: "System prompt" }, { id: "visibility", label: "Appearance & visibility" }, { id: "permissions", label: "Permissions & tools" }, { id: "harness", label: "Harness" }, { id: "availability", label: "Availability" }]

  let toolAction: PolicyAction = $state("deny")

  function addPermissionRule() {
    form = { ...form, permissionRules: [...form.permissionRules, { permission: "", pattern: "*", action: "ask" }] }
  }

  function removePermissionRule(index: number) {
    form = { ...form, permissionRules: form.permissionRules.filter((_, i) => i !== index) }
  }

  function updatePermissionRule(index: number, field: keyof PolicyRule, value: string) {
    form = {
      ...form,
      permissionRules: form.permissionRules.map((r, i) => (i === index ? { ...r, [field]: value } : r)),
    }
  }

  function toggleTool(id: string) {
    const next = new Set(selectedTools)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    selectedTools = next
  }

  function applyToolSelection() {
    if (selectedTools.size === 0) return
    const newRules: PolicyRule[] = Array.from(selectedTools).map((tool) => ({
      permission: tool,
      pattern: "*",
      action: toolAction,
    }))
    const existingKeys = new Set(form.permissionRules.map((r) => `${r.permission}:${r.pattern}`))
    const dedupedRules = newRules.filter((r) => !existingKeys.has(`${r.permission}:${r.pattern}`))
    if (dedupedRules.length === 0) {
      addToast("All selected tools already have a rule.", "warning")
      return
    }
    form = { ...form, permissionRules: [...form.permissionRules, ...dedupedRules] }
    selectedTools = new Set()
  }
</script>

  <div class="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
    <nav aria-label="Persona configuration sections" class="flex flex-wrap gap-2 lg:sticky lg:top-0 lg:flex-col">
      {#each sections as item}
        <button type="button" class="rounded-lg border px-4 py-3 text-left text-sm font-medium {section === item.id ? 'border-[var(--primary)] bg-[var(--muted)] text-[var(--primary)]' : 'border-transparent hover:bg-[var(--muted)]'}" aria-pressed={section === item.id} onclick={() => { section = item.id }}>{item.label}</button>
      {/each}
    </nav>
    <div class="min-w-0 space-y-6">
    <h2 class="text-xl font-semibold">{sections.find((item) => item.id === section)?.label}</h2>
    <div class="space-y-5" hidden={section !== "identity"}>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <label for="persona-name" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Name</label>
        <input
          id="persona-name"
          type="text"
          value={form.name}
          placeholder="e.g. security-review"
          pattern="^[a-z0-9][a-z0-9-]*$"
          class="input-field"
          oninput={(e) => { form = { ...form, name: e.currentTarget.value.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+/, "") } }}
        />
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Unique identifier used in agent config. Lowercase letters, digits, and hyphens only.</p>
      </div>
      <div>
        <label for="persona-mode" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Mode</label>
        <select
          id="persona-mode"
          class="select-field"
          value={form.mode}
          onchange={(e) => { form = { ...form, mode: e.currentTarget.value } }}
        >
          <option value="primary">Primary - Acts as main agent</option>
          <option value="subagent">Sub-agent - Used by other agents</option>
          <option value="all">All - Both primary and sub-agent</option>
        </select>
      </div>
    </div>
    <div>
      <label for="persona-description" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Description</label>
      <input
        id="persona-description"
        type="text"
        value={form.description}
        placeholder="When to use this persona"
        class="input-field"
        oninput={(e) => { form = { ...form, description: e.currentTarget.value } }}
      />
    </div>
    <div>
      <label for="persona-specialty" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Specialty</label>
      <input
        id="persona-specialty"
        type="text"
        value={form.specialty}
        placeholder="e.g. security-review, testing, docs"
        class="input-field"
        oninput={(e) => { form = { ...form, specialty: e.currentTarget.value } }}
      />
      <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">Short role/domain label the orchestrator uses to match this persona to a task when delegating.</p>
    </div>
    </div>
    <div class="space-y-5" hidden={section !== "models"}>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <label for="persona-model-strategy" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Model Strategy</label>
        <select
          id="persona-model-strategy"
          class="select-field"
          value={form.modelStrategy}
          onchange={(e) => {
            const strategy = e.currentTarget.value
            form = {
              ...form,
              modelStrategy: strategy,
              model: strategy !== "fixed" ? "" : form.model,
              routingRules: strategy === "routed" && form.routingRules.length === 0 ? [emptyRule()] : form.routingRules,
            }
          }}
        >
          <option value="inherit">Inherit - Uses parent/session model</option>
          <option value="user_choice">User Choice - User selects model</option>
          <option value="fixed">Fixed - Locked to a specific model</option>
          <option value="routed">Routed - Route by message complexity</option>
        </select>
        <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
          {#if form.modelStrategy === "inherit"}
            Sub-agents inherit the parent's model. Primary agents use the session model.
          {:else if form.modelStrategy === "user_choice"}
            Users can freely choose which model to use with this persona.
          {:else if form.modelStrategy === "routed"}
            Routes to different models based on message complexity, file count, keywords, etc.
          {:else}
            Admin locks this persona to a specific model. Users cannot override.
          {/if}
        </p>
      </div>
      {#if form.modelStrategy === "fixed"}
        <div>
          <label for="persona-model" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Model</label>
          {#if availableModels.length > 0}
            <select
              id="persona-model"
              class="select-field"
              value={form.model}
              onchange={(e) => { form = { ...form, model: e.currentTarget.value } }}
            >
              <option value="">Select a model...</option>
              {#each availableModels as m}
                <option value="{m.providerId}/{m.modelId}">{m.providerId}/{m.modelId}</option>
              {/each}
            </select>
          {:else}
            <input
              id="persona-model"
              type="text"
              value={form.model}
              placeholder="e.g. anthropic/claude-sonnet-4"
              class="input-field font-mono"
              oninput={(e) => { form = { ...form, model: e.currentTarget.value } }}
            />
          {/if}
          <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">Format: provider/model (e.g. anthropic/claude-sonnet-4)</p>
        </div>
      {/if}
    </div>
    {#if form.modelStrategy === "routed"}
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <span class="block text-sm font-medium text-[var(--ellmgate-text)]">Routing Rules</span>
          <button
            type="button"
            class="btn-ghost"
            onclick={() => { form = { ...form, routingRules: [...form.routingRules, emptyRule()] } }}
          >+ Add Rule</button>
        </div>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] -mt-2">Rules are evaluated in priority order (lowest first). First match wins. All conditions within a rule must match (AND logic).</p>
        {#each form.routingRules as rule, ri (ri)}
          <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-3">
            <div class="flex items-center justify-between">
              <span class="text-xs font-semibold text-[var(--ellmgate-text-secondary)] uppercase tracking-wide">Rule {ri + 1}</span>
              <button
                type="button"
                class="btn-ghost-destructive"
                onclick={() => { form = { ...form, routingRules: form.routingRules.filter((_, i) => i !== ri) } }}
              >Remove</button>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label for="rule-{ri}-label" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Label</label>
                <input
                  id="rule-{ri}-label"
                  type="text"
                  value={rule.label}
                  placeholder="e.g. Quick edits"
                  class="input-field text-sm"
                  oninput={(e) => {
                    form = { ...form, routingRules: form.routingRules.map((r, i) => i === ri ? { ...r, label: e.currentTarget.value } : r) }
                  }}
                />
              </div>
              <div>
                <label for="rule-{ri}-priority" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Priority</label>
                <input
                  id="rule-{ri}-priority"
                  type="number"
                  min="0"
                  value={rule.priority}
                  class="input-field text-sm"
                  oninput={(e) => {
                    form = { ...form, routingRules: form.routingRules.map((r, i) => i === ri ? { ...r, priority: parseInt(e.currentTarget.value) || 0 } : r) }
                  }}
                />
              </div>
              <div>
                <label for="rule-{ri}-model" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Target Model</label>
                {#if availableModels.length > 0}
                  <select
                    id="rule-{ri}-model"
                    class="select-field text-sm"
                    value={rule.model}
                    onchange={(e) => {
                      form = { ...form, routingRules: form.routingRules.map((r, i) => i === ri ? { ...r, model: e.currentTarget.value } : r) }
                    }}
                  >
                    <option value="">Select model...</option>
                    {#each availableModels as m}
                      <option value="{m.providerId}/{m.modelId}">{m.providerId}/{m.modelId}</option>
                    {/each}
                  </select>
                {:else}
                  <input
                    type="text"
                    value={rule.model}
                    placeholder="provider/model"
                    class="input-field text-sm font-mono"
                    oninput={(e) => {
                      form = { ...form, routingRules: form.routingRules.map((r, i) => i === ri ? { ...r, model: e.currentTarget.value } : r) }
                    }}
                  />
                {/if}
              </div>
            </div>
            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Conditions (all must match)</span>
                <button
                  type="button"
                  class="text-xs link-primary"
                  onclick={() => {
                    form = {
                      ...form,
                      routingRules: form.routingRules.map((r, i) =>
                        i === ri ? { ...r, conditions: [...r.conditions, { type: "complexity_score", operator: "lte", value: 3 }] } : r
                      ),
                    }
                  }}
                >+ Add Condition</button>
              </div>
              {#each rule.conditions as condition, ci (ci)}
                <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-2">
                  <select
                    class="select-field text-xs flex-1"
                    aria-label={`Rule ${ri + 1} condition ${ci + 1} type`}
                    value={condition.type}
                    onchange={(e) => {
                      const newType = e.currentTarget.value
                      const defaults: Record<string, { operator: string; value: string | number }> = {
                        message_length: { operator: "gt", value: 500 },
                        file_count: { operator: "gte", value: 1 },
                        keyword_match: { operator: "matches", value: "" },
                        agent_mode: { operator: "eq", value: "subagent" },
                        complexity_score: { operator: "lte", value: 3 },
                      }
                      const d = defaults[newType] ?? { operator: "eq", value: "" }
                      form = {
                        ...form,
                        routingRules: form.routingRules.map((r, i) =>
                          i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { type: newType, operator: d.operator, value: d.value } : c) } : r
                        ),
                      }
                    }}
                  >
                    <option value="complexity_score">Complexity Score</option>
                    <option value="message_length">Message Length</option>
                    <option value="file_count">File Count</option>
                    <option value="keyword_match">Keyword Match</option>
                    <option value="agent_mode">Agent Mode</option>
                  </select>
                  {#if condition.type === "keyword_match"}
                    <select
                      class="select-field text-xs w-24"
                      aria-label={`Rule ${ri + 1} condition ${ci + 1} operator`}
                      value={condition.operator}
                      onchange={(e) => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { ...c, operator: e.currentTarget.value } : c) } : r
                          ),
                        }
                      }}
                    >
                      <option value="matches">Matches</option>
                      <option value="eq">Not Matches</option>
                    </select>
                    <input
                      type="text"
                      aria-label={`Rule ${ri + 1} condition ${ci + 1} value`}
                      value={String(condition.value)}
                      placeholder="regex pattern"
                      class="input-field text-xs font-mono flex-1"
                      oninput={(e) => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { ...c, value: e.currentTarget.value } : c) } : r
                          ),
                        }
                      }}
                    />
                  {:else if condition.type === "agent_mode"}
                    <select
                      class="select-field text-xs w-24"
                      aria-label={`Rule ${ri + 1} condition ${ci + 1} operator`}
                      value={condition.operator}
                      onchange={(e) => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { ...c, operator: e.currentTarget.value } : c) } : r
                          ),
                        }
                      }}
                    >
                      <option value="eq">Is</option>
                      <option value="matches">Is Not</option>
                    </select>
                    <select
                      class="select-field text-xs flex-1"
                      aria-label={`Rule ${ri + 1} condition ${ci + 1} value`}
                      value={String(condition.value)}
                      onchange={(e) => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { ...c, value: e.currentTarget.value } : c) } : r
                          ),
                        }
                      }}
                    >
                      <option value="subagent">Sub-agent</option>
                      <option value="primary">Primary</option>
                    </select>
                  {:else}
                    <select
                      class="select-field text-xs w-20"
                      aria-label={`Rule ${ri + 1} condition ${ci + 1} operator`}
                      value={condition.operator}
                      onchange={(e) => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { ...c, operator: e.currentTarget.value } : c) } : r
                          ),
                        }
                      }}
                    >
                      <option value="lt">&lt;</option>
                      <option value="lte">&le;</option>
                      <option value="eq">=</option>
                      <option value="gte">&ge;</option>
                      <option value="gt">&gt;</option>
                    </select>
                    <input
                      type="number"
                      aria-label={`Rule ${ri + 1} condition ${ci + 1} value`}
                      value={Number(condition.value)}
                      class="input-field text-xs w-20"
                      oninput={(e) => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.map((c, j) => j === ci ? { ...c, value: parseInt(e.currentTarget.value) || 0 } : c) } : r
                          ),
                        }
                      }}
                    />
                  {/if}
                  {#if rule.conditions.length > 1}
                    <button
                      type="button"
                      class="btn-ghost-destructive p-0.5"
                      title="Remove condition"
                      aria-label={`Remove rule ${ri + 1} condition ${ci + 1}`}
                      onclick={() => {
                        form = {
                          ...form,
                          routingRules: form.routingRules.map((r, i) =>
                            i === ri ? { ...r, conditions: r.conditions.filter((_, j) => j !== ci) } : r
                          ),
                        }
                      }}
                    >
                      <X class="h-3.5 w-3.5" />
                    </button>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        {/each}
        {#if form.routingRules.length === 0}
          <p class="text-sm text-[var(--ellmgate-text-secondary)] text-center py-4">No routing rules. Add at least one rule to use routed strategy.</p>
        {/if}
      </div>
    {/if}
    </div>
    <div class="space-y-5" hidden={section !== "prompt"}>
    <div>
      <label for="persona-prompt" class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">System Prompt</label>
      <textarea
        id="persona-prompt"
        value={form.prompt}
        placeholder="Instructions for the AI agent..."
        class="input-field font-mono text-sm min-h-[320px]"
        rows="6"
        oninput={(e) => { form = { ...form, prompt: e.currentTarget.value } }}
      ></textarea>
    </div>
    </div>
    <div class="space-y-5" hidden={section !== "visibility"}>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <span class="block text-sm font-medium text-[var(--ellmgate-text)] mb-1">Colour</span>
        <div class="flex items-center gap-2">
          <input
            type="color"
            aria-label="Persona colour"
            value={isPersonaColor(form.color) ? form.color : "#3498DB"}
            class="h-9 w-9 rounded border border-[var(--ellmgate-border)] cursor-pointer"
            oninput={(e) => { form = { ...form, color: e.currentTarget.value } }}
          />
          <input
            type="text"
            aria-label="Persona colour hex value"
            aria-describedby="persona-color-help"
            value={form.color}
            placeholder="None"
            class="input-field font-mono"
            oninput={(e) => { form = { ...form, color: e.currentTarget.value } }}
          />
          {#if form.color}
            <button type="button" class="btn-ghost shrink-0 px-3" onclick={() => { form = { ...form, color: "" } }}>Clear</button>
          {/if}
        </div>
        <p id="persona-color-help" class="mt-1 text-xs {form.color && !isPersonaColor(form.color.trim()) ? 'text-[var(--ellmgate-error)]' : 'text-[var(--ellmgate-text-secondary)]'}">
          {form.color && !isPersonaColor(form.color.trim())
            ? "Use a hex colour like #3498DB."
            : "Shown as a dot beside this agent in the TUI, Desktop, VS Code and WebUI. Leave empty for the theme colour."}
        </p>
      </div>
      <div class="flex flex-col gap-3 pt-6">
        <div class="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.enabled}
            id="persona-enabled"
            onchange={() => { form = { ...form, enabled: !form.enabled } }}
          />
          <label for="persona-enabled" class="text-sm text-[var(--ellmgate-text)]">Enabled</label>
        </div>
        <div class="flex items-center gap-2">
          <input
            type="checkbox"
            checked={form.hidden}
            id="persona-hidden"
            onchange={() => { form = { ...form, hidden: !form.hidden } }}
          />
          <label for="persona-hidden" class="text-sm text-[var(--ellmgate-text)]">Hidden from autocomplete</label>
        </div>
      </div>
    </div>
    </div>
    <div class="space-y-5" hidden={section !== "permissions"}>
    <div>
      <div class="flex items-center justify-between mb-2">
        <span class="text-sm font-medium text-[var(--ellmgate-text)]">Permission Rules</span>
        <button type="button" class="btn-ghost" onclick={addPermissionRule}>+ Add Rule</button>
      </div>
      <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-2">
        Rules are evaluated the same way policy rules are — an admin policy's own rules always apply first; a
        persona's rules can only narrow what the policy already allows, never loosen it.
      </p>

      {#if form.permissionRules.length === 0}
        <div class="rounded-lg border border-dashed border-[var(--ellmgate-border)] p-6 text-center">
          <p class="text-sm text-[var(--ellmgate-text-secondary)]">No rules defined yet.</p>
          <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-1">This persona inherits tenant policy and default permissions as-is.</p>
        </div>
      {:else}
        <div class="hidden sm:grid sm:grid-cols-[1fr_1fr_120px_40px] gap-2 mb-1 px-1">
          <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Permission</span>
          <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Pattern</span>
          <span class="text-xs font-medium text-[var(--ellmgate-text-secondary)]">Action</span>
          <span></span>
        </div>
        <div class="space-y-2">
          {#each form.permissionRules as rule, i}
            <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_120px_40px] gap-2 items-center rounded-md border border-[var(--ellmgate-border)] p-2">
              <input
                type="text"
                aria-label={`Permission ${i + 1}`}
                value={rule.permission}
                placeholder="bash, edit, read, *…"
                class="input-field text-sm font-mono"
                oninput={(e) => updatePermissionRule(i, "permission", e.currentTarget.value)}
              />
              <input
                type="text"
                aria-label={`Pattern ${i + 1}`}
                value={rule.pattern}
                placeholder="*, *.env, src/**…"
                class="input-field text-sm font-mono"
                oninput={(e) => updatePermissionRule(i, "pattern", e.currentTarget.value)}
              />
              <select
                aria-label={`Action ${i + 1}`}
                value={displayedAction(rule.action)}
                class="select-field text-sm"
                onchange={(e) => updatePermissionRule(i, "action", e.currentTarget.value)}
              >
                {#each POLICY_ACTION_OPTIONS as option (option.value)}
                  <option value={option.value} title={option.description}>{option.label}</option>
                {/each}
              </select>
              <button type="button"
                class="btn-ghost-destructive px-2 justify-self-center"
                aria-label={`Remove permission rule ${i + 1}`}
                onclick={() => removePermissionRule(i)}
              >
                &times;
              </button>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
      <div>
        <span class="text-sm font-medium text-[var(--ellmgate-text)]">Tool Access</span>
        <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5">
          Restrict which tools this persona can use at all — separate from the fine-grained pattern rules above.
        </p>
      </div>

      <div class="grid grid-cols-2 md:grid-cols-3 gap-1.5">
        {#each toolAccessCategories as tool}
          <label
            class="flex items-start gap-2 rounded-md px-2 py-1.5 cursor-pointer hover:bg-[color-mix(in_srgb,var(--ellmgate-primary)_6%,transparent)] transition-colors"
          >
            <input type="checkbox" checked={selectedTools.has(tool.id)} onchange={() => toggleTool(tool.id)} class="mt-0.5" />
            <div class="min-w-0">
              <span class="text-sm font-medium text-[var(--ellmgate-text)]">{tool.label}</span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)] truncate">{tool.description}</span>
            </div>
          </label>
        {/each}
      </div>

      {#if selectedTools.size > 0}
        <div class="flex flex-wrap items-center gap-3 pt-1">
          <div class="flex items-center gap-2">
            <span class="text-xs text-[var(--ellmgate-text-secondary)]">Action:</span>
            <select value={toolAction} class="select-field text-sm max-w-[200px]" onchange={(e) => { const next = e.currentTarget.value; if (isPolicyAction(next)) toolAction = next }}>
              {#each POLICY_ACTION_OPTIONS as option (option.value)}
                <option value={option.value} title={option.description}>{option.label}</option>
              {/each}
            </select>
          </div>
          <button type="button" class="btn-primary" onclick={applyToolSelection}>
            Add {selectedTools.size} Tool Rule{selectedTools.size === 1 ? "" : "s"}
          </button>
          <button type="button" class="btn-ghost" onclick={() => { selectedTools = new Set() }}>Clear</button>
        </div>
      {/if}
    </div>
  </div>
    <div class="space-y-5" hidden={section !== "harness"}>
      <HarnessEditor bind:form={harness} builtIns={options.builtInHarnesses} knownTools={options.knownTools} skills={options.skills} agentNames={options.agentNames} issues={harnessIssues} lockedReason={harnessLockedReason} />
    </div>
    <div class="space-y-5" hidden={section !== "availability"}>
      <p class="text-sm text-[var(--muted-foreground)]">Choose the apps that offer this persona and who receives it. Policy still decides what it may do for each person.</p>
      <AvailabilityEditor bind:form={availability} targets={options.audience} idPrefix="persona-availability" />
    </div>
    </div>
  </div>
