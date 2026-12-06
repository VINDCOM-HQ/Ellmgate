<script lang="ts">
  import Badge from "#lib/components/Badge.svelte"
  import {
    PERMISSION_GROUPS,
    isCataloguedFlag,
    permissionFlagsInGroup,
  } from "#lib/role-permission-catalogue.ts"

  let {
    flags,
    readOnly = false,
    onToggle,
  }: {
    flags: Readonly<Record<string, boolean>>
    readOnly?: boolean
    onToggle: (key: string, enabled: boolean) => void
  } = $props()

  const otherFlags = $derived(Object.keys(flags).filter((key) => flags[key] === true && !isCataloguedFlag(key)).sort())
</script>

<div class="space-y-4">
  <div>
    <h4 class="text-sm font-medium text-[var(--ellmgate-text)]">Console permissions</h4>
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      What people with this role can do in the admin console. Leave everything unticked for a role that only shapes agent access.
    </p>
  </div>

  {#each PERMISSION_GROUPS as group (group.id)}
    <fieldset class="rounded-lg border border-[var(--ellmgate-border)] p-3">
      <legend class="px-1 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">{group.label}</legend>
      <div class="space-y-2.5">
        {#each permissionFlagsInGroup(group.id) as flag (flag.key)}
          <label class="flex cursor-pointer items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              class="mt-0.5"
              checked={flags[flag.key] === true}
              disabled={readOnly}
              onchange={(e) => onToggle(flag.key, e.currentTarget.checked)}
            />
            <span class="min-w-0">
              <span class="flex flex-wrap items-center gap-2 font-medium text-[var(--ellmgate-text)]">
                {flag.label}
                {#if flag.enterprise}
                  <Badge variant="purple">Enterprise</Badge>
                {/if}
              </span>
              <span class="block text-xs text-[var(--ellmgate-text-secondary)]">{flag.description}</span>
            </span>
          </label>
        {/each}
      </div>
    </fieldset>
  {/each}

  {#if otherFlags.length > 0}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Also granted and kept as they are:
      {#each otherFlags as key, index (key)}
        <code class="font-mono">{key}</code>{index < otherFlags.length - 1 ? ", " : ""}
      {/each}
    </p>
  {/if}

  <p class="text-xs text-[var(--ellmgate-text-secondary)]">
    Enterprise permissions can be granted on any edition; the screens they unlock need an Enterprise licence.
  </p>
</div>
