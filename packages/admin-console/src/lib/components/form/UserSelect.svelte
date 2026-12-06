<script lang="ts" module>
  export type UserOption = { id: string; idpUserId?: string; displayName: string; email: string }
</script>

<script lang="ts">
  import FormSelect from "./FormSelect.svelte"

  let {
    value = $bindable(""),
    users,
    valueKey = "id",
    placeholder = "Select a user",
    disabled = false,
    error = false,
    id = undefined,
    onchange,
  }: {
    value?: string
    users: readonly UserOption[]
    valueKey?: "id" | "idpUserId"
    placeholder?: string
    disabled?: boolean
    error?: boolean
    id?: string
    onchange?: (value: string) => void
  } = $props()

  function optionValue(user: UserOption): string {
    return valueKey === "idpUserId" ? (user.idpUserId ?? user.id) : user.id
  }
</script>

<FormSelect bind:value {disabled} {error} {id} onchange={() => onchange?.(value)}>
  <option value="">{placeholder}</option>
  {#each users as user (user.id)}
    <option value={optionValue(user)}>{user.displayName} &lt;{user.email}&gt;</option>
  {/each}
</FormSelect>
