<script lang="ts" module>
  export type RoleOption = { id: string; name: string }
</script>

<script lang="ts">
  import FormSelect from "./FormSelect.svelte"

  let {
    value = $bindable(""),
    roles,
    exclude = [],
    placeholder = "Select a role",
    disabled = false,
    error = false,
    id = undefined,
    onchange,
  }: {
    value?: string
    roles: readonly RoleOption[]
    exclude?: readonly string[]
    placeholder?: string
    disabled?: boolean
    error?: boolean
    id?: string
    onchange?: (value: string) => void
  } = $props()

  const visibleRoles = $derived(roles.filter((role) => role.id === value || !exclude.includes(role.id)))
</script>

<FormSelect bind:value {disabled} {error} {id} onchange={() => onchange?.(value)}>
  <option value="">{placeholder}</option>
  {#each visibleRoles as role (role.id)}
    <option value={role.id}>{role.name}</option>
  {/each}
</FormSelect>
