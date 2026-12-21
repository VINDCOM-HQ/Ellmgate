<script lang="ts">
  import ConfigurationEditorPage from "#lib/components/ConfigurationEditorPage.svelte"
  import ScopePicker from "./ScopePicker.svelte"
  import { goto } from "$app/navigation"
  import { MODE_OPTIONS, everyDeviceWarning, formProblems, invalidHostnames, hostnamesOf, type FormState, type Targets } from "./elevated-execution-view"

  let { editing, form = $bindable(), targets, saving, onsave, dirty = false }: {
    dirty?: boolean
    editing: boolean
    form: FormState
    targets: Targets
    saving: boolean
    onsave: () => void
  } = $props()

  const problems = $derived(formProblems(form, new Date()))
  const badHosts = $derived(invalidHostnames(form.hostnamesText))
  const showEveryDevice = $derived(everyDeviceWarning(form))
  const peopleCount = $derived(form.userIds.length + form.roleIds.length)
  const deviceCount = $derived(form.activationIds.length + form.tokenIds.length + hostnamesOf(form.hostnamesText).length)
  const touched = $derived(peopleCount > 0 || deviceCount > 0 || form.peopleKind === "anyone" || form.devicesKind === "any")

  function update(patch: Partial<FormState>): void {
    form = { ...form, ...patch }
  }
</script>

<ConfigurationEditorPage {dirty} description="Choose the behavior, people and devices for this entry." sections={[{ id: "entry-mode", label: "Behavior" }, { id: "entry-people", label: "People" }, { id: "entry-devices", label: "Devices" }, { id: "entry-details", label: "Details" }]} backHref="/elevated-execution" title={editing ? "Edit elevated execution entry" : "New elevated execution entry"}>
  {#snippet content(active: string)}
    <div data-testid="elevated-entry-form">
      <section class="entry-section" aria-labelledby="entry-mode" data-section="entry-mode" hidden={active !== "entry-mode"}>
        <div>
          <h3 id="entry-mode" class="sr-only">Behavior</h3>
          <p class="entry-help">While running with administrator or root rights.</p>
        </div>
        <div class="min-w-0 space-y-3">
          <label for="elevated-mode" class="sr-only">Behavior</label>
          <select id="elevated-mode" class="select-field" value={form.mode} onchange={(event) => update({ mode: event.currentTarget.value as FormState["mode"] })}>
            {#each MODE_OPTIONS as option (option.value)}<option value={option.value}>{option.label}</option>{/each}
          </select>
          <p class="rounded-lg bg-[var(--ellmgate-background)] p-3 text-sm" role="status">
            {#if form.mode === "approve"}
              Every local tool call asks for approval and identifies its administrator rights. Approval is never remembered.
            {:else if form.mode === "refuse"}
              Commands and local files are blocked. Chat, web search and gateway tools remain available.
            {:else}
              Commands and local files may run with administrator rights. Existing controls, rules, sandbox restrictions and audit still apply.
            {/if}
          </p>
          <p class="entry-help">A matching Refuse always wins. Otherwise, Allow with approval takes precedence over Allow.</p>
        </div>
      </section>

      <section class="entry-section" aria-labelledby="entry-people" data-section="entry-people" hidden={active !== "entry-people"}>
        <div>
          <h3 id="entry-people" class="sr-only">People</h3>
          <p class="entry-help">{form.peopleKind === "anyone" ? "Applies to anyone on the devices below." : `${peopleCount} people or roles selected.`}</p>
        </div>
        <div class="min-w-0 space-y-3">
          <fieldset class="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <legend class="sr-only">People</legend>
            <label class="flex items-center gap-2"><input type="radio" name="elevated-people" checked={form.peopleKind === "selected"} onchange={() => update({ peopleKind: "selected" })} />Selected people and roles</label>
            <label class="flex items-center gap-2"><input type="radio" name="elevated-people" checked={form.peopleKind === "anyone"} onchange={() => update({ peopleKind: "anyone" })} />Anyone</label>
          </fieldset>
          {#if form.peopleKind === "selected"}
            <div data-testid="elevated-people-users">
              <ScopePicker label="People" options={targets.users.map((user) => ({ id: user.id, label: user.displayName, detail: user.email }))} selected={form.userIds} onchange={(userIds) => update({ userIds })} />
            </div>
            <ScopePicker label="Roles" options={targets.roles.map((role) => ({ id: role.id, label: role.name }))} selected={form.roleIds} onchange={(roleIds) => update({ roleIds })} />
            {#if peopleCount === 0}<p class="entry-help">Choose at least one person or role.</p>{/if}
          {/if}
        </div>
      </section>

      <section class="entry-section" aria-labelledby="entry-devices" data-section="entry-devices" hidden={active !== "entry-devices"}>
        <div>
          <h3 id="entry-devices" class="sr-only">Devices</h3>
          <p class="entry-help">Both the person and device must match.</p>
          <p class="entry-help">{form.devicesKind === "any" ? "Any enrolled device." : `${deviceCount} devices, groups or hostnames selected.`}</p>
        </div>
        <div class="min-w-0 space-y-3">
          <fieldset class="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <legend class="sr-only">Devices</legend>
            <label class="flex items-center gap-2"><input type="radio" name="elevated-devices" checked={form.devicesKind === "selected"} onchange={() => update({ devicesKind: "selected" })} />Selected devices</label>
            <label class="flex items-center gap-2"><input type="radio" name="elevated-devices" checked={form.devicesKind === "any"} onchange={() => update({ devicesKind: "any" })} />Any enrolled device</label>
          </fieldset>
          {#if form.devicesKind === "selected"}
            <div data-testid="elevated-devices-enrolled">
              <ScopePicker label="Enrolled devices" options={targets.devices.map((device) => ({ id: device.id, label: device.hostname ?? device.id.slice(0, 8), detail: [device.platform, device.makProtection === "tpm" ? "TPM" : null, device.scope === "bot_replica" ? "Bot host" : null].filter(Boolean).join(" · ") }))} selected={form.activationIds} onchange={(activationIds) => update({ activationIds })} />
            </div>
            <ScopePicker label="Device groups" options={targets.groups.map((group) => ({ id: group.id, label: group.label, detail: "Enrolment token" }))} selected={form.tokenIds} onchange={(tokenIds) => update({ tokenIds })} />
            <details open={form.hostnamesText.trim() !== ""} class="rounded-lg border border-[var(--ellmgate-border)]">
              <summary class="cursor-pointer px-3 py-2 text-sm font-medium">Match by hostname <span class="font-normal text-[var(--ellmgate-text-secondary)]">· weaker identity</span></summary>
              <div class="space-y-2 border-t border-[var(--ellmgate-border)] p-3">
                <label for="elevated-hostnames" class="block text-sm">Hostname (reported by the device, weaker)</label>
                <textarea id="elevated-hostnames" rows="2" class="input-field resize-y font-mono text-sm" placeholder="build-01" value={form.hostnamesText} oninput={(event) => update({ hostnamesText: event.currentTarget.value })}></textarea>
                <p class="entry-help">One per line. Prefer enrolled devices or groups. A hostname matches only when enrolment recorded it, no other active device has it, and the device still reports it.</p>
                {#if badHosts.length > 0}<p class="text-sm text-[var(--ellmgate-error)]">Not valid: {badHosts.join(", ")}</p>{/if}
              </div>
            </details>
          {/if}
          {#if showEveryDevice}
            <p class="rounded-lg border border-[var(--ellmgate-warning)] bg-[color-mix(in_srgb,var(--ellmgate-warning)_8%,transparent)] p-3 text-sm" role="status" data-testid="elevated-every-device-warning">This entry applies on every enrolled device these people use. Prefer selecting only the devices that must run elevated.</p>
          {/if}
          <label class="flex items-start gap-2 text-sm">
            <input type="checkbox" class="mt-1" checked={form.requireHardwareKey} onchange={() => update({ requireHardwareKey: !form.requireHardwareKey })} />
            <span>Require hardware-backed machine key <span class="block entry-help">Only devices with a machine key held in a TPM can match.</span></span>
          </label>
          <p class="entry-help">Unenrolled, revoked or suspected-clone devices never match.</p>
        </div>
      </section>

      <section class="entry-section" aria-labelledby="entry-details" data-section="entry-details" hidden={active !== "entry-details"}>
        <div>
          <h3 id="entry-details" class="sr-only">Details</h3>
          <p class="entry-help">{form.expiresOn ? "An expiry is set." : "No expiry set."} {form.enabled ? "Entry enabled." : "Entry disabled."}</p>
        </div>
        <div class="min-w-0 space-y-3">
          <label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.enabled} onchange={() => update({ enabled: !form.enabled })} />Enabled</label>
          <details open={form.expiresOn !== "" || form.note !== ""} class="rounded-lg border border-[var(--ellmgate-border)]">
            <summary class="cursor-pointer px-3 py-2 text-sm font-medium">Expiry and note <span class="font-normal text-[var(--ellmgate-text-secondary)]">· optional</span></summary>
            <div class="space-y-3 border-t border-[var(--ellmgate-border)] p-3">
              <div><label for="elevated-expiry" class="mb-1 block text-sm">Expiry (optional)</label><input id="elevated-expiry" type="datetime-local" class="input-field" value={form.expiresOn} oninput={(event) => update({ expiresOn: event.currentTarget.value })} /></div>
              <div><label for="elevated-note" class="mb-1 block text-sm">Note</label><textarea id="elevated-note" rows="2" maxlength={500} class="input-field resize-y text-sm" placeholder="Why this device must run elevated" value={form.note} oninput={(event) => update({ note: event.currentTarget.value })}></textarea></div>
            </div>
          </details>
        </div>
      </section>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="space-y-3 px-6 py-4">
      {#if touched && problems.length > 0}
        <ul class="space-y-1 text-sm text-[var(--ellmgate-error)]" data-testid="elevated-form-problems" aria-label="Changes needed before saving">
          {#each problems as problem (problem)}<li>{problem}</li>{/each}
        </ul>
      {/if}
      <div class="flex flex-wrap items-center gap-3">
        <button class="btn-primary" onclick={onsave} disabled={saving || problems.length > 0}>{saving ? "Saving..." : editing ? "Save entry" : "Create entry"}</button>
        <button class="btn-ghost" onclick={() => goto("/elevated-execution")}>Cancel</button>
      </div>
    </div>
  {/snippet}
</ConfigurationEditorPage>

<style>
  .entry-section { display: grid; gap: 1rem; padding: 1.5rem; }
  .entry-section[hidden] { display: none; }
  .entry-help { margin-top: 0; font-size: 0.75rem; line-height: 1.5; color: var(--ellmgate-text-secondary); }
  @media (min-width: 768px) { .entry-section { grid-template-columns: minmax(0, 1fr); gap: 1rem; } }
</style>
