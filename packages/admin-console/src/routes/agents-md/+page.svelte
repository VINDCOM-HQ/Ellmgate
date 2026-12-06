<script lang="ts">
  import { onMount } from "svelte"
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import Tabs from "#lib/components/Tabs.svelte"
  import TemplatesTab from "#lib/components/agents-md/TemplatesTab.svelte"
  import AssignmentsTab from "#lib/components/agents-md/AssignmentsTab.svelte"
  import EffectiveTab from "#lib/components/agents-md/EffectiveTab.svelte"
  import { requestAllPages, requestJson } from "#lib/components/agents-md/api.ts"
  import type { TemplateSummary } from "#lib/components/agents-md/agents-md-form.ts"
  import type { UserOption } from "#lib/components/form/UserSelect.svelte"
  import type { RoleOption } from "#lib/components/form/RoleSelect.svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { AgentsMdViews } from "@vindcom/platform-core/schemas/agents-md-views"

  const TABS = [
    { id: "templates", label: "Templates" },
    { id: "assignments", label: "Assignments" },
    { id: "effective", label: "Effective template" },
  ]

  let activeTab = $state("templates")
  let templates: TemplateSummary[] = $state([])
  let users: UserOption[] = $state([])
  let roles: RoleOption[] = $state([])
  let loading = $state(true)

  async function loadTemplates() {
    const result = await requestJson(AgentsMdViews.TemplateSummary.array(), "/api/v1/agents-md/templates")
    if (result.ok) {
      templates = result.data
    } else {
      addToast(result.error, "error")
    }
  }

  async function loadDirectory() {
    const [userResult, roleResult] = await Promise.all([
      requestAllPages(AgentsMdViews.UserOption, "/api/v1/users"),
      requestJson(AgentsMdViews.RoleOption.array(), "/api/v1/roles"),
    ])
    if (userResult.ok) {
      users = userResult.data.map((u) => ({ id: u.id, idpUserId: u.idpUserId ?? undefined, displayName: u.displayName, email: u.email }))
    }
    if (roleResult.ok) roles = roleResult.data.map((r) => ({ id: r.id, name: r.name }))
  }

  onMount(async () => {
    await Promise.all([loadTemplates(), loadDirectory()])
    loading = false
  })
</script>

<svelte:head>
  <title>AGENTS.md - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="AGENTS.md"
    description="Write AGENTS.md templates and choose who gets which one. The Ellmgate agent writes the chosen template to the top folder of the user's git repository and keeps it in sync."
  />

  <div class="alert-warning rounded-lg border px-4 py-3 text-sm space-y-1" data-testid="agents-md-warnings">
    <p>
      The agent replaces any existing AGENTS.md in the repository and keeps it in sync. Edits users make to the file are
      replaced on the next sync. The agent keeps a backup of the original file and of user edits on the user's machine.
    </p>
    <p>
      The agent takes its instructions from the assigned template itself, delivered with the managed configuration, and
      writes it to AGENTS.md at the top of the repository. It does not read AGENTS.md or any other instruction file it
      finds in the repository's folders.
    </p>
    <p>Git is not changed. The file is not added to .gitignore, so users decide whether to commit it.</p>
  </div>

  <Tabs bind:value={activeTab} tabs={TABS}>
    {#snippet children(tab)}
      {#if tab === "templates"}
        <TemplatesTab {templates} {loading} onchanged={loadTemplates} />
      {:else if tab === "assignments"}
        <AssignmentsTab {templates} {users} {roles} onchanged={loadTemplates} />
      {:else}
        <EffectiveTab {users} />
      {/if}
    {/snippet}
  </Tabs>
</div>
