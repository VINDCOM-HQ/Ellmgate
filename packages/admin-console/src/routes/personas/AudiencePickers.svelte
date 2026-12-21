<script lang="ts">
  import ScopePicker from "#lib/components/elevated-execution/ScopePicker.svelte"
  import type { AudienceTargets } from "#lib/personas/availability-form.ts"

  type Audience = { userIds: string[]; roleIds: string[]; departmentIds: string[] }

  let {
    audience,
    targets,
    everyoneLine,
    onchange,
  }: {
    audience: Audience
    targets: AudienceTargets
    everyoneLine: string
    onchange: (next: Audience) => void
  } = $props()

  const count = $derived(audience.userIds.length + audience.roleIds.length + audience.departmentIds.length)
</script>

<div class="space-y-3">
  <p class="text-xs text-[var(--muted-foreground)]">
    {count === 0 ? everyoneLine : "Only people who match at least one of these. Everyone else is left out."}
  </p>
  <div class="grid gap-4 lg:grid-cols-3">
    <div class="min-w-0 space-y-1">
      <span class="text-xs font-medium">People</span>
      <ScopePicker label="People" options={targets.users} selected={audience.userIds} onchange={(userIds) => onchange({ ...audience, userIds })} />
    </div>
    <div class="min-w-0 space-y-1">
      <span class="text-xs font-medium">Roles</span>
      <ScopePicker label="Roles" options={targets.roles} selected={audience.roleIds} onchange={(roleIds) => onchange({ ...audience, roleIds })} />
    </div>
    <div class="min-w-0 space-y-1">
      <span class="text-xs font-medium">Departments</span>
      <ScopePicker label="Departments" options={targets.departments} selected={audience.departmentIds} onchange={(departmentIds) => onchange({ ...audience, departmentIds })} />
    </div>
  </div>
</div>
