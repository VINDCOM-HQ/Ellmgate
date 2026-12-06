<script lang="ts">
  import { EFFORT_LEVELS, type DefaultEffort, type EffortLevel, type RoleEffortForm } from "#lib/role-form.ts"

  let {
    effort,
    readOnly = false,
    onchange,
  }: {
    effort: RoleEffortForm
    readOnly?: boolean
    onchange: (next: RoleEffortForm) => void
  } = $props()

  const LEVEL_LABELS: Readonly<Record<EffortLevel, string>> = {
    off: "Off (no thinking)",
    low: "Low",
    medium: "Medium",
    high: "High",
    max: "Max (no limit)",
  }

  function isLevel(value: string): value is EffortLevel {
    return (EFFORT_LEVELS as readonly string[]).includes(value)
  }

  function isDefaultEffort(value: string): value is DefaultEffort {
    return value === "auto" || isLevel(value)
  }
</script>

<div>
  <h4 class="text-sm font-medium text-[var(--ellmgate-text)] mb-1">Thinking effort</h4>
  <p class="text-xs text-[var(--ellmgate-text-secondary)] mb-3">
    Caps how hard agents may think for people with this role. When someone has several roles, the lowest cap wins.
  </p>
  <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
    <div>
      <label for="effort-max" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Max effort</label>
      <select
        id="effort-max"
        value={effort.maxEffort}
        class="select-field text-sm"
        disabled={readOnly}
        onchange={(e) => {
          const value = e.currentTarget.value
          if (isLevel(value)) onchange({ ...effort, maxEffort: value })
        }}
      >
        {#each EFFORT_LEVELS as level (level)}
          <option value={level}>{LEVEL_LABELS[level]}</option>
        {/each}
      </select>
    </div>
    <div>
      <label for="effort-default" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">Default effort</label>
      <select
        id="effort-default"
        value={effort.defaultEffort}
        class="select-field text-sm"
        disabled={readOnly}
        onchange={(e) => {
          const value = e.currentTarget.value
          if (isDefaultEffort(value)) onchange({ ...effort, defaultEffort: value })
        }}
      >
        <option value="auto">Auto (adaptive)</option>
        {#each EFFORT_LEVELS as level (level)}
          <option value={level}>{level === "off" ? "Off" : level === "max" ? "Max" : LEVEL_LABELS[level]}</option>
        {/each}
      </select>
    </div>
    <div class="flex items-end pb-1">
      <label class="flex items-center gap-2 text-sm text-[var(--ellmgate-text)] cursor-pointer">
        <input
          type="checkbox"
          checked={effort.allowAuto}
          disabled={readOnly}
          onchange={(e) => onchange({ ...effort, allowAuto: e.currentTarget.checked })}
        />
        Allow auto effort mode
      </label>
    </div>
  </div>
</div>
