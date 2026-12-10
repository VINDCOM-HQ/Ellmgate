<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import { goto } from "$app/navigation"
  import { Plus, ShieldOff, TriangleAlert } from "@lucide/svelte"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import DataTable from "#lib/components/DataTable.svelte"
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte"
  import Badge from "#lib/components/Badge.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import EntrySheet from "#lib/components/elevated-execution/EntrySheet.svelte"
  import EffectiveCheckCard from "#lib/components/elevated-execution/EffectiveCheckCard.svelte"
  import ElevatedDevicesCard from "#lib/components/elevated-execution/ElevatedDevicesCard.svelte"
  import {
    EMPTY_TARGETS,
    canManageElevatedExecution,
    defaultForm,
    devicesSummary,
    expiryLabel,
    formFromEntry,
    isExpired,
    modeBadge,
    modeLabel,
    payloadOf,
    peopleSummary,
    type EntryView,
    type FormState,
    type Targets,
  } from "#lib/components/elevated-execution/elevated-execution-view.ts"
  import {
    hasPreselection,
    preselectedForm,
    withoutPreselection,
  } from "#lib/components/elevated-execution/elevated-execution-links.ts"

  let entries = $state<EntryView[]>([])
  let targets = $state<Targets>(EMPTY_TARGETS)
  let loading = $state(true)
  let saving = $state(false)
  let sheetOpen = $state(false)
  let editingId = $state<string | null>(null)
  let confirmDeleteId = $state<string | null>(null)
  let form = $state<FormState>(defaultForm())
  let reportsKey = $state(0)

  const canManage = $derived(canManageElevatedExecution(page.data.permissionFlags))
  const now = $derived(new Date())

  async function loadEntries(): Promise<void> {
    try {
      const response = await consoleFetch("/api/v1/elevated-execution")
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        addToast(errorMessageOf(body, "Elevated execution entries could not be loaded."), "error")
        return
      }
      entries = (body as { data: EntryView[] }).data
    } catch {
      addToast("Elevated execution entries could not be loaded.", "error")
    } finally {
      loading = false
    }
  }

  async function loadTargets(): Promise<void> {
    try {
      const response = await consoleFetch("/api/v1/elevated-execution/targets")
      if (!response.ok) return
      targets = ((await response.json()) as { data: Targets }).data
    } catch {
      targets = EMPTY_TARGETS
    }
  }

  function openPreselected(): void {
    const preselected = canManage ? preselectedForm(page.url.searchParams, targets) : null
    if (hasPreselection(page.url.searchParams)) {
      void goto(withoutPreselection(page.url.href), { replace: true, shallow: true, state: {} })
    }
    if (!preselected) return
    editingId = null
    form = preselected
    sheetOpen = true
  }

  onMount(async () => {
    await Promise.all([loadEntries(), loadTargets()])
    openPreselected()
  })

  function openCreate(): void {
    editingId = null
    form = defaultForm()
    sheetOpen = true
  }

  function openEdit(entry: EntryView): void {
    if (!canManage) return
    editingId = entry.id
    form = formFromEntry(entry)
    sheetOpen = true
  }

  async function save(): Promise<void> {
    saving = true
    try {
      const url = editingId ? `/api/v1/elevated-execution/${editingId}` : "/api/v1/elevated-execution"
      const response = await consoleFetch(url, {
        method: editingId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payloadOf(form)),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        addToast(errorMessageOf(body, "The entry could not be saved."), "error")
        return
      }
      addToast(editingId ? "Entry saved. Devices pick it up on their next config check." : "Entry created.")
      sheetOpen = false
      await loadEntries()
      reportsKey += 1
    } catch {
      addToast("The entry could not be saved.", "error")
    } finally {
      saving = false
    }
  }

  async function remove(id: string): Promise<void> {
    try {
      const response = await consoleFetch(`/api/v1/elevated-execution/${id}`, { method: "DELETE" })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        addToast(errorMessageOf(body, "The entry could not be deleted."), "error")
        return
      }
      entries = entries.filter((entry) => entry.id !== id)
      reportsKey += 1
      addToast("Entry deleted.")
    } catch {
      addToast("The entry could not be deleted.", "error")
    } finally {
      confirmDeleteId = null
    }
  }
</script>

<svelte:head>
  <title>Elevated execution - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Elevated execution"
    description="Decide whether the agent may run commands and use files while Ellmgate runs with administrator or root rights."
  >
    {#snippet actions()}
      {#if canManage}
        <button class="btn-primary flex shrink-0 items-center gap-2 whitespace-nowrap" onclick={openCreate}>
          <Plus class="h-4 w-4" /> New entry
        </button>
      {/if}
    {/snippet}
  </PageHeader>

  <section class="card space-y-2 p-4" data-testid="elevated-default">
    <div class="flex items-center gap-2">
      <ShieldOff class="h-4 w-4 text-[var(--ellmgate-text-secondary)]" strokeWidth={1.75} />
      <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">Refuse is the default</h2>
      <Badge variant="red">Refuse</Badge>
    </div>
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">
      When Desktop, the TUI, VS Code or a bot host runs elevated (Run as administrator, sudo, root or a service account),
      the agent cannot run commands or use local files unless an entry below allows it for that person on that device.
      Chat, web search and gateway tools keep working. An entry applies only when both the person and the device match;
      any matching Refuse wins, otherwise the strictest of Allow with approval and Allow applies. Devices that are not
      enrolled, revoked or suspected to be clones never match.
    </p>
  </section>

  <DataTable
    {loading}
    empty={!loading && entries.length === 0}
    emptyMessage="No entries. Every person on every device gets Refuse while running elevated."
    columns={7}
  >
    {#snippet header()}
      <tr>
        <th>Mode</th>
        <th>People</th>
        <th>Devices</th>
        <th>Expiry</th>
        <th>Note</th>
        <th>Enabled</th>
        <th class="text-right">Actions</th>
      </tr>
    {/snippet}
    {#each entries as entry (entry.id)}
      <tr data-testid="elevated-entry-row">
        <td><Badge variant={modeBadge(entry.mode)}>{modeLabel(entry.mode)}</Badge></td>
        <td class="max-w-[220px] text-sm text-[var(--ellmgate-text)]">
          {peopleSummary(entry.people, targets).join(", ")}
        </td>
        <td class="max-w-[260px] text-sm text-[var(--ellmgate-text)]">
          <span>{devicesSummary(entry.devices, targets).join(", ")}</span>
          {#if entry.requireHardwareKey}
            <span class="badge badge-green ml-1">TPM required</span>
          {/if}
          {#if entry.appliesOnEveryDevice && entry.mode !== "refuse"}
            <span class="mt-1 flex items-center gap-1 text-xs text-[var(--ellmgate-warning)]">
              <TriangleAlert class="h-3 w-3" strokeWidth={1.75} /> Applies on every device they use
            </span>
          {/if}
        </td>
        <td class="text-xs text-[var(--ellmgate-text-secondary)]">
          {#if isExpired(entry.expiresAt, now)}
            <Badge variant="gray">Expired</Badge>
          {:else}
            {expiryLabel(entry.expiresAt, now)}
          {/if}
        </td>
        <td class="max-w-[220px] truncate text-sm text-[var(--ellmgate-text-secondary)]" title={entry.note}>
          {entry.note || "—"}
        </td>
        <td>
          <Badge variant={entry.enabled ? "green" : "gray"}>{entry.enabled ? "Enabled" : "Disabled"}</Badge>
        </td>
        <td>
          {#if canManage}
            <div class="flex items-center justify-end gap-1">
              <button class="btn-ghost" onclick={() => openEdit(entry)}>Edit</button>
              <span class="h-5 w-px bg-[var(--ellmgate-border)]" aria-hidden="true"></span>
              <button class="btn-ghost-destructive" onclick={() => (confirmDeleteId = entry.id)}>Delete</button>
            </div>
          {:else}
            <span class="block text-right text-xs text-[var(--ellmgate-text-secondary)]">Read only</span>
          {/if}
        </td>
      </tr>
    {/each}
  </DataTable>

  {#if !canManage}
    <p class="text-xs text-[var(--ellmgate-text-secondary)]">
      Read only. Changing elevated execution needs the Manage security permission.
    </p>
  {/if}

  <EffectiveCheckCard {targets} {entries} />
  <ElevatedDevicesCard refreshKey={reportsKey} />
</div>

{#if canManage}
  <EntrySheet bind:open={sheetOpen} bind:form editing={editingId !== null} {targets} {saving} onsave={save} />
{/if}

<ConfirmDialog
  open={confirmDeleteId !== null}
  title="Delete elevated execution entry"
  message="The people and devices this entry allowed get Refuse again on their next config check."
  confirmLabel="Delete"
  variant="danger"
  onconfirm={() => {
    if (confirmDeleteId) remove(confirmDeleteId)
  }}
  oncancel={() => (confirmDeleteId = null)}
/>
