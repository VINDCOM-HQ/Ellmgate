<script lang="ts">
  import Sheet from "#lib/components/Sheet.svelte"
  import { TriangleAlert } from "@lucide/svelte"
  import {
    MODE_OPTIONS,
    everyDeviceWarning,
    formProblems,
    invalidHostnames,
    toggled,
    type FormState,
    type Targets,
  } from "#lib/components/elevated-execution/elevated-execution-view.ts"

  let {
    open = $bindable(false),
    editing,
    form = $bindable(),
    targets,
    saving,
    onsave,
  }: {
    open?: boolean
    editing: boolean
    form: FormState
    targets: Targets
    saving: boolean
    onsave: () => void
  } = $props()

  const problems = $derived(formProblems(form, new Date()))
  const badHosts = $derived(invalidHostnames(form.hostnamesText))
  const showEveryDevice = $derived(everyDeviceWarning(form))
  const touched = $derived(
    form.userIds.length + form.roleIds.length + form.activationIds.length + form.tokenIds.length > 0 ||
      form.hostnamesText.trim() !== "" ||
      form.peopleKind === "anyone" ||
      form.devicesKind === "any",
  )

  function update(patch: Partial<FormState>): void {
    form = { ...form, ...patch }
  }
</script>

<Sheet bind:open title={editing ? "Edit elevated execution entry" : "New elevated execution entry"} width="xl">
  {#snippet content()}
    <div class="space-y-6 px-6 py-5" data-testid="elevated-entry-form">
      <fieldset>
        <legend class="mb-2 block text-sm font-medium text-[var(--ellmgate-text)]">Mode</legend>
        <div class="grid grid-cols-1 gap-2 md:grid-cols-3">
          {#each MODE_OPTIONS as option (option.value)}
            <label
              class="cursor-pointer rounded-lg border p-3 transition-colors
                {form.mode === option.value
                ? 'border-[var(--ellmgate-primary)] bg-[color-mix(in_srgb,var(--ellmgate-primary)_8%,transparent)]'
                : 'border-[var(--ellmgate-border)] hover:border-[var(--ellmgate-text-secondary)]'}"
            >
              <input
                type="radio"
                class="sr-only"
                name="elevated-mode"
                value={option.value}
                checked={form.mode === option.value}
                onchange={() => update({ mode: option.value })}
              />
              <span class="block text-sm font-semibold text-[var(--ellmgate-text)]">{option.label}</span>
              <span class="mt-0.5 block text-xs text-[var(--ellmgate-text-secondary)]">{option.hint}</span>
            </label>
          {/each}
        </div>
      </fieldset>

      <fieldset class="space-y-2">
        <legend class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">People</legend>
        <div class="flex flex-wrap gap-4 text-sm">
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="elevated-people"
              checked={form.peopleKind === "selected"}
              onchange={() => update({ peopleKind: "selected" })}
            />
            Selected people and roles
          </label>
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="elevated-people"
              checked={form.peopleKind === "anyone"}
              onchange={() => update({ peopleKind: "anyone" })}
            />
            Anyone
          </label>
        </div>
        {#if form.peopleKind === "selected"}
          <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <p class="mb-1 text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">People</p>
              <div class="max-h-48 overflow-y-auto rounded-lg border border-[var(--ellmgate-border)] p-2" data-testid="elevated-people-users">
                {#each targets.users as user (user.id)}
                  <label class="flex items-center gap-2 py-1 text-sm">
                    <input
                      type="checkbox"
                      checked={form.userIds.includes(user.id)}
                      onchange={() => update({ userIds: toggled(form.userIds, user.id) })}
                    />
                    <span class="text-[var(--ellmgate-text)]">{user.displayName}</span>
                    <span class="truncate text-xs text-[var(--ellmgate-text-secondary)]">{user.email}</span>
                  </label>
                {:else}
                  <p class="text-xs text-[var(--ellmgate-text-secondary)]">No people yet.</p>
                {/each}
              </div>
            </div>
            <div>
              <p class="mb-1 text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Roles</p>
              <div class="max-h-48 overflow-y-auto rounded-lg border border-[var(--ellmgate-border)] p-2">
                {#each targets.roles as role (role.id)}
                  <label class="flex items-center gap-2 py-1 text-sm">
                    <input
                      type="checkbox"
                      checked={form.roleIds.includes(role.id)}
                      onchange={() => update({ roleIds: toggled(form.roleIds, role.id) })}
                    />
                    <span class="text-[var(--ellmgate-text)]">{role.name}</span>
                  </label>
                {:else}
                  <p class="text-xs text-[var(--ellmgate-text-secondary)]">No roles yet.</p>
                {/each}
              </div>
            </div>
          </div>
        {/if}
      </fieldset>

      <fieldset class="space-y-2">
        <legend class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Devices</legend>
        <div class="flex flex-wrap gap-4 text-sm">
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="elevated-devices"
              checked={form.devicesKind === "selected"}
              onchange={() => update({ devicesKind: "selected" })}
            />
            Selected devices
          </label>
          <label class="flex items-center gap-2">
            <input
              type="radio"
              name="elevated-devices"
              checked={form.devicesKind === "any"}
              onchange={() => update({ devicesKind: "any" })}
            />
            Any enrolled device
          </label>
        </div>
        {#if form.devicesKind === "selected"}
          <div>
            <p class="mb-1 text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">Enrolled devices</p>
            <div class="max-h-56 overflow-y-auto rounded-lg border border-[var(--ellmgate-border)] p-2" data-testid="elevated-devices-enrolled">
              {#each targets.devices as device (device.id)}
                <label class="flex items-center gap-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={form.activationIds.includes(device.id)}
                    onchange={() => update({ activationIds: toggled(form.activationIds, device.id) })}
                  />
                  <span class="font-mono text-[var(--ellmgate-text)]">{device.hostname ?? device.id.slice(0, 8)}</span>
                  {#if device.platform}
                    <span class="text-xs text-[var(--ellmgate-text-secondary)]">{device.platform}</span>
                  {/if}
                  {#if device.makProtection === "tpm"}
                    <span class="badge badge-green">TPM</span>
                  {/if}
                  {#if device.scope === "bot_replica"}
                    <span class="badge badge-blue">Bot host</span>
                  {/if}
                </label>
              {:else}
                <p class="text-xs text-[var(--ellmgate-text-secondary)]">No enrolled devices yet.</p>
              {/each}
            </div>
          </div>
          <div>
            <p class="mb-1 text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">
              Device groups (enrolment token)
            </p>
            <div class="max-h-40 overflow-y-auto rounded-lg border border-[var(--ellmgate-border)] p-2">
              {#each targets.groups as group (group.id)}
                <label class="flex items-center gap-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={form.tokenIds.includes(group.id)}
                    onchange={() => update({ tokenIds: toggled(form.tokenIds, group.id) })}
                  />
                  <span class="text-[var(--ellmgate-text)]">{group.label}</span>
                </label>
              {:else}
                <p class="text-xs text-[var(--ellmgate-text-secondary)]">No enrolment tokens yet.</p>
              {/each}
            </div>
          </div>
          <div>
            <label for="elevated-hostnames" class="mb-1 block text-xs font-medium uppercase tracking-wide text-[var(--ellmgate-text-secondary)]">
              Hostname (reported by the device, weaker)
            </label>
            <textarea
              id="elevated-hostnames"
              rows="3"
              class="input-field resize-y font-mono text-sm"
              placeholder="build-01"
              value={form.hostnamesText}
              oninput={(event) => update({ hostnamesText: event.currentTarget.value })}
            ></textarea>
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
              One per line. A hostname matches only an enrolled device whose enrolment recorded that hostname, when no other
              active device has it and the device reports it now. Prefer an enrolled device or a group.
            </p>
            {#if badHosts.length > 0}
              <p class="mt-1 text-xs text-[var(--ellmgate-error)]">Not valid: {badHosts.join(", ")}</p>
            {/if}
          </div>
        {/if}
      </fieldset>

      {#if showEveryDevice}
        <div class="alert alert-warning" role="status" data-testid="elevated-every-device-warning">
          <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
          <p>This entry names only people, so it applies on every device they use. Prefer naming the devices that must run elevated.</p>
        </div>
      {/if}

      <label class="flex items-start gap-3 rounded-lg border border-[var(--ellmgate-border)] p-3 text-sm">
        <input
          type="checkbox"
          class="mt-0.5"
          checked={form.requireHardwareKey}
          onchange={() => update({ requireHardwareKey: !form.requireHardwareKey })}
        />
        <span>
          <span class="block font-medium text-[var(--ellmgate-text)]">Require hardware-backed machine key</span>
          <span class="block text-xs text-[var(--ellmgate-text-secondary)]">
            Matches only devices whose machine key is held in a TPM.
          </span>
        </span>
      </label>

      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <label for="elevated-expiry" class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Expiry (optional)</label>
          <input
            id="elevated-expiry"
            type="datetime-local"
            class="input-field"
            value={form.expiresOn}
            oninput={(event) => update({ expiresOn: event.currentTarget.value })}
          />
        </div>
        <label class="flex items-center gap-3 self-end text-sm">
          <input type="checkbox" checked={form.enabled} onchange={() => update({ enabled: !form.enabled })} />
          <span class="text-[var(--ellmgate-text)]">Enabled</span>
        </label>
      </div>

      <div>
        <label for="elevated-note" class="mb-1 block text-sm font-medium text-[var(--ellmgate-text)]">Note</label>
        <textarea
          id="elevated-note"
          rows="2"
          maxlength={500}
          class="input-field resize-y text-sm"
          placeholder="Why this device must run elevated"
          value={form.note}
          oninput={(event) => update({ note: event.currentTarget.value })}
        ></textarea>
      </div>

      {#if touched && problems.length > 0}
        <ul class="space-y-1 text-xs text-[var(--ellmgate-error)]" data-testid="elevated-form-problems">
          {#each problems as problem (problem)}
            <li>{problem}</li>
          {/each}
        </ul>
      {/if}
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="flex items-center gap-3 px-6 py-4">
      <button class="btn-primary" onclick={onsave} disabled={saving || problems.length > 0}>
        {saving ? "Saving..." : editing ? "Save entry" : "Create entry"}
      </button>
      <button class="btn-ghost" onclick={() => (open = false)}>Cancel</button>
    </div>
  {/snippet}
</Sheet>
