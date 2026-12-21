<script lang="ts">
  import AudiencePickers from "./AudiencePickers.svelte"
  import { APP_LABELS, CLIENT_APPS, type AudienceTargets, type AvailabilityForm, type ClientApp } from "#lib/personas/availability-form.ts"

  let {
    form = $bindable(),
    targets,
    idPrefix = "availability",
    disabled = false,
  }: { form: AvailabilityForm; targets: AudienceTargets; idPrefix?: string; disabled?: boolean } = $props()

  function toggleApp(app: ClientApp) {
    const apps = form.apps.includes(app) ? form.apps.filter((entry) => entry !== app) : [...form.apps, app]
    form = { ...form, apps }
  }
</script>

<div class="space-y-5">
  <fieldset class="space-y-3" {disabled}>
    <legend class="text-sm font-medium">Apps</legend>
    <div class="flex flex-col gap-2 sm:flex-row sm:gap-6">
      <label class="flex items-center gap-2 text-sm">
        <input type="radio" name={`${idPrefix}-apps`} checked={!form.appsLimited} onchange={() => { form = { ...form, appsLimited: false } }} />
        Every app
      </label>
      <label class="flex items-center gap-2 text-sm">
        <input type="radio" name={`${idPrefix}-apps`} checked={form.appsLimited} onchange={() => { form = { ...form, appsLimited: true } }} />
        Only these apps
      </label>
    </div>
    {#if form.appsLimited}
      <div class="flex flex-wrap gap-2" role="group" aria-label="Apps that offer this agent">
        {#each CLIENT_APPS as app (app)}
          <label class="chip-toggle {form.apps.includes(app) ? 'chip-toggle-active' : ''}">
            <input type="checkbox" class="sr-only" checked={form.apps.includes(app)} onchange={() => toggleApp(app)} />
            {APP_LABELS[app]}
          </label>
        {/each}
      </div>
      {#if form.apps.length === 0}
        <p class="flex items-center gap-2 text-xs" role="status"><span class="status-dot" data-tone="amber" aria-hidden="true"></span>No app is chosen, so no one is offered this agent.</p>
      {/if}
    {/if}
  </fieldset>

  <fieldset class="space-y-3" {disabled}>
    <legend class="text-sm font-medium">Who receives it</legend>
    <AudiencePickers
      audience={{ userIds: form.userIds, roleIds: form.roleIds, departmentIds: form.departmentIds }}
      {targets}
      everyoneLine="Everyone in the organisation. Pick people, roles or departments to narrow it; anyone who matches one of them receives it."
      onchange={(next) => { form = { ...form, ...next } }}
    />
  </fieldset>
</div>

<style>
  label.chip-toggle {
    cursor: pointer;
  }

  label.chip-toggle:has(input:focus-visible) {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }
</style>
