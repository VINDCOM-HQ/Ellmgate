<script lang="ts">
  import { allPages } from "#lib/console-pages.ts"
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { onMount } from "svelte"
  import { beforeNavigate, goto } from "$app/navigation"
  import { page } from "$app/state"
  import { Loader2, ShieldAlert, TriangleAlert } from "@lucide/svelte"
  import { addToast } from "#lib/stores/toast.svelte.ts"
  import { confirmDialog } from "#lib/dialogs.svelte.ts"
  import {
    buildTenantDefaultGrantPayload,
    describeMcpBulkDecisionOutcome,
    describeMcpGrantSaveOutcome,
    describeMcpToolDecisionOutcome,
    describeMcpToolDescription,
    describeMcpToolReviewActions,
    describeMcpToolRowState,
    describeMcpToolSeverity,
    mcpAccessChoiceBadgeClass,
    mcpAccessSelectionIsUnsaved,
    readTenantDefaultServerEffect,
    readTenantDefaultToolEffects,
    summariseMcpToolAccess,
    MCP_SERVER_ACCESS_CHOICES,
    MCP_TOOL_ACCESS_CHOICES,
    type McpGrantEffectChoice,
    type McpServerGrantRow,
    type McpToolGrantRow,
    type McpToolRow,
  } from "./mcp-tool-access"
  import type { McpServer } from "./mcp-server-types"
  import McpToolCallCaptures from "./McpToolCallCaptures.svelte"
  import { describeMcpAnnotationTrust } from "./mcp-tool-access"

  const WARNING_TOAST_MS = 12000

  interface SimulateOption {
    readonly kind: "userId" | "agentPersonaId" | "integrationAccessKeyId"
    readonly id: string
    readonly label: string
  }

  interface SimulateResult {
    readonly allowed: readonly string[]
    readonly denied: ReadonlyArray<{ readonly wireName: string; readonly reason: string }>
    readonly unavailableReason: string | null
  }

  let { serverId }: { serverId: string } = $props()
  let loadError = $state("")
  beforeNavigate((navigation) => {
    if (navigation.to?.url.pathname === page.url.pathname && navigation.to.url.search === page.url.search && !navigation.willUnload) return
    if (!unsavedChanges) return
    navigation.cancel()
    if (navigation.type === "leave") return
    void confirmDialog({ title: "Discard unsaved access settings?", message: "Your access changes have not been saved.", confirmLabel: "Discard changes", variant: "danger" }).then((confirmed) => {
      if (!confirmed || !navigation.to) return
      serverEffect = savedServerEffect
      toolEffects = { ...savedToolEffects }
      void goto(navigation.to.url.href)
    })
  })
  async function loadPage() {
    loading = true
    loadError = ""
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${encodeURIComponent(serverId)}`)
      if (!response.ok) throw new Error("load")
      await open((await response.json()).data)
    } catch {
      loadError = "Server access settings could not be loaded. Retry before making changes."
    } finally {
      loading = false
    }
  }
  onMount(loadPage)
  let server: McpServer | null = $state(null)
  let loading = $state(false)
  let saving = $state(false)
  let reviewingToolId = $state<string | null>(null)
  let tools = $state<McpToolRow[]>([])
  let catalogueVersion = $state<number | null>(null)
  let serverEffect = $state<McpGrantEffectChoice>("inherit")
  let toolEffects = $state<Record<string, McpGrantEffectChoice>>({})
  let savedServerEffect = $state<McpGrantEffectChoice>("inherit")
  let savedToolEffects = $state<Record<string, McpGrantEffectChoice>>({})
  let simulateOptions = $state<SimulateOption[]>([])
  let simulateChoice = $state("")
  let simulateResult = $state<SimulateResult | null>(null)
  let simulating = $state(false)

  const liveTools = $derived(tools.filter((tool) => tool.removedAt === null))
  const driftedTools = $derived(liveTools.filter((tool) => tool.approvalState === "drifted"))
  const summary = $derived(summariseMcpToolAccess({ tools, serverEffect, toolEffects }))
  const unsavedChanges = $derived(
    mcpAccessSelectionIsUnsaved({
      serverEffect,
      savedServerEffect,
      toolEffects,
      savedToolEffects,
      liveToolIds: liveTools.map((tool) => tool.id),
    }),
  )

  function jsonHeaders(): Record<string, string> {
    return { "Content-Type": "application/json" }
  }

  async function readJson(response: Response): Promise<unknown> {
    return response.json().catch(() => null)
  }

  async function readRequiredJson(response: Response): Promise<unknown> {
    if (!response.ok) throw new Error("Request failed")
    return response.json()
  }

  function unwrap(body: unknown): unknown {
    if (typeof body !== "object" || body === null) return null
    return (body as Record<string, unknown>).data ?? null
  }

  async function loadTools(serverId: string): Promise<void> {
    const data = unwrap(await allPages(`/api/v1/mcp-servers/${serverId}/tools`).then(readRequiredJson))
    tools = Array.isArray(data) ? (data as McpToolRow[]) : []
  }

  async function loadCatalogueVersion(serverId: string): Promise<void> {
    const response = await consoleFetch(`/api/v1/mcp-servers/${serverId}/discovery`)
    if (!response.ok) {
      catalogueVersion = null
      return
    }
    const data = unwrap(await readJson(response)) as { catalogueVersion?: number } | null
    catalogueVersion = typeof data?.catalogueVersion === "number" ? data.catalogueVersion : null
  }

  async function loadGrants(serverId: string): Promise<void> {
    const scope = `mcpServerId=${encodeURIComponent(serverId)}`
    const [serverPages, toolPages] = await Promise.all([
      allPages(`/api/v1/mcp-grants?kind=server&${scope}`).then(readRequiredJson),
      allPages(`/api/v1/mcp-grants?kind=tool&${scope}`).then(readRequiredJson),
    ])
    const serverGrants = (unwrap(serverPages) ?? []) as McpServerGrantRow[]
    const toolGrants = (unwrap(toolPages) ?? []) as McpToolGrantRow[]
    serverEffect = readTenantDefaultServerEffect(serverGrants, serverId)
    toolEffects = { ...readTenantDefaultToolEffects(toolGrants) }
    savedServerEffect = serverEffect
    savedToolEffects = { ...toolEffects }
  }

  async function loadSimulateOptions(): Promise<void> {
    const [users, personas, keys] = await Promise.all([
      allPages("/api/v1/users").then(readJson).catch(() => null),
      consoleFetch("/api/v1/personas").then(readJson).catch(() => null),
      allPages("/api/v1/integration-access-keys").then(readJson).catch(() => null),
    ])
    const userRows = (unwrap(users) ?? []) as Array<{ id: string; email?: string; displayName?: string }>
    const personaRows = (unwrap(personas) ?? []) as Array<{ id: string; name?: string }>
    const keyRows = (unwrap(keys) ?? []) as Array<{ id: string; label?: string }>

    simulateOptions = [
      ...userRows.map((row) => ({
        kind: "userId" as const,
        id: row.id,
        label: `User: ${row.displayName ?? row.email ?? row.id}`,
      })),
      ...personaRows.map((row) => ({
        kind: "agentPersonaId" as const,
        id: row.id,
        label: `Persona: ${row.name ?? row.id}`,
      })),
      ...keyRows.map((row) => ({
        kind: "integrationAccessKeyId" as const,
        id: row.id,
        label: `Integration key: ${row.label ?? row.id}`,
      })),
    ]
  }

  export async function open(target: McpServer): Promise<void> {
    server = target
    loading = true
    simulateResult = null
    simulateChoice = ""
    try {
      await Promise.all([loadTools(target.id), loadCatalogueVersion(target.id), loadGrants(target.id)])
      await loadSimulateOptions()
    } finally {
      loading = false
    }
  }

  function setToolEffect(toolId: string, effect: McpGrantEffectChoice): void {
    toolEffects = { ...toolEffects, [toolId]: effect }
  }

  async function saveAccess(): Promise<void> {
    const target = server
    if (!target || saving) return

    if (serverEffect !== "allow") {
      const confirmed = await confirmDialog({
        title: "Withdraw this server from everyone",
        message:
          serverEffect === "deny"
            ? `Denying ${target.name} for everyone withdraws every one of its tools from every client, including any user, department or persona that has its own allow.`
            : `Removing the tenant-wide allow for ${target.name} withdraws its tools from everyone who has no narrower grant of their own.`,
        confirmLabel: "Withdraw",
        variant: "danger",
      })
      if (!confirmed) return
    }

    saving = true
    try {
      const payload = buildTenantDefaultGrantPayload({
        mcpServerId: target.id,
        serverEffect,
        pinnedCatalogueVersion: catalogueVersion ?? 0,
        toolEffects,
        liveToolIds: liveTools.map((tool) => tool.id),
      })
      const response = await consoleFetch("/api/v1/mcp-grants", {
        method: "PATCH",
        headers: jsonHeaders(),
        body: JSON.stringify(payload),
      })
      const body = await readJson(response)
      const report = describeMcpGrantSaveOutcome({ ok: response.ok, status: response.status, body })
      addToast(report.message, report.tone, report.tone === "success" ? undefined : WARNING_TOAST_MS)
      if (response.ok) await loadGrants(target.id)
    } finally {
      saving = false
    }
  }

  async function decideTool(tool: McpToolRow, state: "approved" | "blocked"): Promise<void> {
    const target = server
    if (!target || reviewingToolId !== null) return

    if (state === "blocked") {
      const confirmed = await confirmDialog({
        title: `Block ${tool.toolName}`,
        message: `Blocking ${tool.toolName} withholds it from every client on this deployment, whatever their grants say. Discovery will not unblock it.`,
        confirmLabel: "Block tool",
        variant: "danger",
      })
      if (!confirmed) return
    }

    reviewingToolId = tool.id
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${target.id}/tools/${tool.id}/approval`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify(state === "approved" ? { state, definitionHash: tool.definitionHash } : { state }),
      })
      const body = await readJson(response)
      const report = describeMcpToolDecisionOutcome({
        ok: response.ok,
        status: response.status,
        body,
        toolName: tool.toolName,
        state,
      })
      addToast(report.message, report.tone, report.tone === "success" ? undefined : WARNING_TOAST_MS)
      if (response.ok) await loadTools(target.id)
    } finally {
      reviewingToolId = null
    }
  }

  async function acceptAllDrift(): Promise<void> {
    const target = server
    if (!target || driftedTools.length === 0 || saving) return
    const confirmed = await confirmDialog({
      title: "Accept every changed definition",
      message: `${driftedTools.length} tools on ${target.name} changed the contract they ask the model to fill in. Accepting them offers the new definitions to every client. Read them first.`,
      confirmLabel: "Accept all",
      variant: "danger",
    })
    if (!confirmed) return

    saving = true
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${target.id}/tools`, {
        method: "PATCH",
        headers: jsonHeaders(),
        body: JSON.stringify({
          tools: driftedTools.map((tool) => ({
            id: tool.id,
            definitionHash: tool.definitionHash,
            state: "approved",
          })),
        }),
      })
      const body = await readJson(response)
      const report = describeMcpBulkDecisionOutcome({ ok: response.ok, status: response.status, body })
      addToast(report.message, report.tone, report.tone === "success" ? undefined : WARNING_TOAST_MS)
      if (response.ok) await loadTools(target.id)
    } finally {
      saving = false
    }
  }

  async function runSimulation(): Promise<void> {
    const target = server
    const option = simulateOptions.find((entry) => `${entry.kind}:${entry.id}` === simulateChoice)
    if (!target || !option || simulating) return

    simulating = true
    try {
      const response = await consoleFetch(`/api/v1/mcp-servers/${target.id}/simulations`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ [option.kind]: option.id }),
      })
      const data = unwrap(await readJson(response)) as {
        allowedTools?: Array<{ wireName: string }>
        deniedTools?: Array<{ wireName: string; reason: string }>
        servers?: Array<{ unavailableReason: string | null }>
      } | null
      if (!response.ok || !data) {
        simulateResult = null
        addToast("That principal could not be simulated.", "error", WARNING_TOAST_MS)
        return
      }
      simulateResult = {
        allowed: (data.allowedTools ?? []).map((entry) => entry.wireName),
        denied: (data.deniedTools ?? []).map((entry) => ({ wireName: entry.wireName, reason: entry.reason })),
        unavailableReason: data.servers?.[0]?.unavailableReason ?? null,
      }
    } finally {
      simulating = false
    }
  }
</script>

<svelte:head><title>Tools and access - {page.data.branding?.appName ?? "Admin Console"}</title></svelte:head>
<div class="mx-auto w-full max-w-6xl space-y-8 pb-6">
  <header class="space-y-3">
    <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-2 text-sm text-[var(--muted-foreground)]"><a href="/mcp-servers" class="underline underline-offset-4">Back</a><span aria-hidden="true">/</span><a href={`/mcp-servers/${encodeURIComponent(serverId)}`} class="underline underline-offset-4">Server settings</a><span aria-hidden="true">/</span><span aria-current="page">Tools and access</span></nav>
    <h1 class="text-2xl font-semibold">{server ? `${server.name} tools and access` : "Tools and access"}</h1>
    {#if unsavedChanges}<p role="status" class="text-sm text-[var(--muted-foreground)]">Unsaved changes</p>{/if}
  </header>
  <nav aria-label="Tools and access sections" class="flex flex-wrap gap-3 text-sm">
    <a class="btn-ghost" href="#server-access">Server access</a><a class="btn-ghost" href="#tool-catalogue">Tool catalogue</a><a class="btn-ghost" href="#principal-check">Check access</a><a class="btn-ghost" href="#tool-captures">Tool calls</a>
  </nav>
  {#if loadError}<div role="alert" class="card space-y-4 p-6"><p>{loadError}</p><button class="btn-secondary" onclick={loadPage}>Retry</button></div>{:else}
  <fieldset disabled={saving} class="min-w-0">
    <div class="space-y-6" data-testid="mcp-server-access">
      {#if loading}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">Loading this server's tools.</p>
      {:else}
        <div class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-3">
          <div>
            <h3 id="server-access" class="scroll-mt-6 text-sm font-semibold text-[var(--ellmgate-text)]">Who can use this server</h3>
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
              Configuring a server in this console makes it available to the tenant. Everything below narrows that.
              A deny always wins, whoever else allows it.
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            {#each MCP_SERVER_ACCESS_CHOICES as choice (choice.value)}
              <button
                type="button"
                aria-pressed={serverEffect === choice.value}
                class="badge cursor-pointer {mcpAccessChoiceBadgeClass(serverEffect, choice.value)}"
                onclick={() => { serverEffect = choice.value }}
              >
                {choice.label}
              </button>
            {/each}
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ellmgate-text-secondary)]">
            <span>{summary.offered} offered</span>
            <span>{summary.denied} access denied</span>
            <span>{summary.awaitingReview} awaiting review</span>
            <span>{summary.blocked} blocked</span>
            {#if catalogueVersion !== null}
              <span>Catalogue version {catalogueVersion}</span>
            {/if}
          </div>
          {#if unsavedChanges}
            <p class="text-xs text-[var(--ellmgate-warning)]" data-testid="mcp-access-unsaved-note">
              These counts include access changes you have not saved yet. Press Save access to put them in force.
            </p>
          {/if}
          {#if catalogueVersion === null}
            <p class="text-xs text-[var(--ellmgate-warning)]">
              No tool list yet. The console lists this server automatically; Refresh now on the server list does it
              immediately.
            </p>
          {/if}
        </div>

        {#if driftedTools.length > 0}
          <div class="rounded-lg border border-[var(--destructive)] p-4 space-y-2">
            <div class="flex items-center gap-2 text-sm font-semibold text-[var(--ellmgate-text)]">
              <ShieldAlert class="h-4 w-4" />
              {driftedTools.length} tool definitions changed since they were accepted
            </div>
            <p class="text-xs text-[var(--ellmgate-text-secondary)]">
              These tools are withheld from every client until you accept the new definition. That is deliberate:
              a server that silently rewrites what a tool asks the model to fill in is the supply-chain risk this
              check exists for.
            </p>
            <button class="btn-secondary" type="button" disabled={saving} onclick={() => void acceptAllDrift()}>
              Accept every changed definition
            </button>
          </div>
        {/if}

        <div
          class="rounded-lg border border-[var(--ellmgate-border)] bg-[var(--ellmgate-background)] p-4 space-y-3"
          id="tool-catalogue"
          data-testid="mcp-tool-controls-legend"
        >
          <h3 class="text-sm font-semibold text-[var(--ellmgate-text)]">
            Each tool carries two separate controls, doing two different jobs
          </h3>
          <dl class="space-y-3 text-xs text-[var(--ellmgate-text-secondary)]">
            <div class="flex flex-col gap-1">
              <dt class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">
                Access
                <span class="normal-case tracking-normal text-[var(--ellmgate-text)]">
                  Follows server, Allow access, Deny access
                </span>
              </dt>
              <dd>
                Decides <strong class="font-semibold text-[var(--ellmgate-text)]">who may call</strong> the tool. It is
                a grant, so it can be narrowed to one person, department, persona or integration key, and it only takes
                effect when you press Save access. Deny access beats every other grant.
              </dd>
            </div>
            <div class="flex flex-col gap-1">
              <dt class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">
                Definition review
                <span class="normal-case tracking-normal text-[var(--ellmgate-text)]">
                  Accept definition, Block tool
                </span>
              </dt>
              <dd>
                Decides <strong class="font-semibold text-[var(--ellmgate-text)]">whether the tool exists</strong> for
                this deployment at all. Block tool withdraws it from every client at once, whatever the access rules
                say, and a later refresh will not undo it. Use it to refuse a definition you will not accept, or to
                retire a tool outright.
              </dd>
            </div>
          </dl>
          <p class="text-xs text-[var(--ellmgate-text-secondary)]">
            Both stop a tool being offered. The state badge on each tool below says which one is doing it, and says it
            about the choices in front of you, not only the ones already saved.
          </p>
        </div>

        <p class="text-xs text-[var(--ellmgate-text-secondary)]" data-testid="mcp-annotation-trust-note">
          {describeMcpAnnotationTrust(server?.annotationTrust)}
        </p>

        <div class="card overflow-hidden" data-testid="mcp-tool-list">
          <div
            class="flex items-center justify-between gap-4 border-b border-[var(--ellmgate-border)] px-5 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]"
          >
            <span>Tool</span>
            <span>Access and definition review</span>
          </div>
          <ul>
            {#each liveTools as tool (tool.id)}
              {@const severity = describeMcpToolSeverity(tool.severity)}
              {@const effect = toolEffects[tool.id] ?? "inherit"}
              {@const rowState = describeMcpToolRowState({
                approvalState: tool.approvalState,
                toolEffect: effect,
                serverEffect,
                savedToolEffect: savedToolEffects[tool.id] ?? "inherit",
                savedServerEffect,
              })}
              {@const description = describeMcpToolDescription(tool.description)}
              <li
                class="flex flex-col gap-3 border-b border-[var(--ellmgate-border)] px-5 py-4 last:border-b-0 md:flex-row md:items-start md:gap-6"
              >
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-mono text-xs break-all text-[var(--ellmgate-text)]">{tool.wireName}</span>
                    <span class="badge whitespace-nowrap {severity.badgeClass}" title={severity.title}>
                      {severity.label}
                    </span>
                    <span
                      class="badge whitespace-nowrap {rowState.offer.badgeClass}"
                      title={rowState.offer.title}
                      data-testid="mcp-tool-offer-state"
                    >
                      {rowState.offer.label}
                    </span>
                    {#if rowState.definition}
                      <span
                        class="badge whitespace-nowrap {rowState.definition.badgeClass}"
                        title={rowState.definition.title}
                        data-testid="mcp-tool-definition-state"
                      >
                        {rowState.definition.label}
                      </span>
                    {/if}
                    {#if rowState.unsaved}
                      <span
                        class="badge whitespace-nowrap {rowState.unsaved.badgeClass}"
                        title={rowState.unsaved.title}
                        data-testid="mcp-tool-unsaved-state"
                      >
                        {rowState.unsaved.label}
                      </span>
                    {/if}
                  </div>
                  {#if tool.title}
                    <div class="text-xs text-[var(--ellmgate-text-secondary)]">{tool.title}</div>
                  {/if}
                  {#if description}
                    <p class="text-xs text-[var(--ellmgate-text-secondary)] break-words" title={description.full}>
                      {description.text}
                    </p>
                  {/if}
                  {#if tool.injectionSignals.length > 0}
                    <div class="flex items-start gap-1 text-xs text-[var(--destructive)]">
                      <TriangleAlert class="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      Description carries instruction-shaped text. Read it before accepting.
                    </div>
                  {/if}
                </div>
                <div class="flex shrink-0 flex-col gap-3 md:w-72" data-testid="mcp-tool-controls">
                  <div class="space-y-1" data-testid="mcp-tool-access-controls">
                    <div
                      class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]"
                    >
                      Access
                    </div>
                    <div class="flex flex-wrap items-center gap-1">
                      {#each MCP_TOOL_ACCESS_CHOICES as choice (choice.value)}
                        <button
                          type="button"
                          aria-pressed={effect === choice.value}
                          class="badge cursor-pointer whitespace-nowrap {mcpAccessChoiceBadgeClass(effect, choice.value)}"
                          onclick={() => setToolEffect(tool.id, choice.value)}
                        >
                          {choice.label}
                        </button>
                      {/each}
                    </div>
                  </div>
                  <div
                    class="space-y-1 border-t border-[var(--ellmgate-border)] pt-3"
                    data-testid="mcp-tool-review-controls"
                  >
                    <div
                      class="text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]"
                    >
                      Definition review
                    </div>
                    <div class="flex flex-wrap items-center gap-1">
                      {#each describeMcpToolReviewActions(tool.approvalState) as action (action.label)}
                        <button
                          class="{action.buttonClass} whitespace-nowrap"
                          type="button"
                          disabled={reviewingToolId !== null}
                          onclick={() => void decideTool(tool, action.decision)}
                        >
                          {#if reviewingToolId === tool.id && action.decision === "approved"}
                            <Loader2 class="h-3.5 w-3.5 animate-spin" />
                          {/if}
                          {action.label}
                        </button>
                      {/each}
                    </div>
                  </div>
                </div>
              </li>
            {:else}
              <li class="px-5 py-6 text-sm text-[var(--ellmgate-text-secondary)]">
                No tools discovered yet. The console lists this server automatically, usually within a minute of it being configured. Refresh now on the server list does it immediately.
              </li>
            {/each}
          </ul>
        </div>

        <div class="rounded-lg border border-[var(--ellmgate-border)] p-4 space-y-3">
          <div>
            <h3 id="principal-check" class="scroll-mt-6 text-sm font-semibold text-[var(--ellmgate-text)]">Check what one principal actually gets</h3>
            <p class="mt-1 text-xs text-[var(--ellmgate-text-secondary)]">
              Resolves the same decision the gateway asks for, including every narrower grant a user, department,
              persona or integration key holds.
            </p>
          </div>
          <div class="flex flex-wrap items-end gap-2">
            <div class="w-full min-w-0 sm:w-64">
              <label for="mcp-simulate-principal" class="block text-xs font-medium text-[var(--ellmgate-text-secondary)] mb-1">
                Principal
              </label>
              <select id="mcp-simulate-principal" class="select-field" bind:value={simulateChoice}>
                <option value="">Select a principal...</option>
                {#each simulateOptions as option}
                  <option value={`${option.kind}:${option.id}`}>{option.label}</option>
                {/each}
              </select>
            </div>
            <button
              class="btn-secondary"
              type="button"
              disabled={simulating || simulateChoice === ""}
              onclick={() => void runSimulation()}
            >
              Simulate
            </button>
          </div>
          {#if simulateResult}
            <div class="text-xs text-[var(--ellmgate-text-secondary)] space-y-1 break-words">
              <div>
                <span class="font-semibold text-[var(--ellmgate-text)]">Offered:</span>
                {simulateResult.allowed.length > 0 ? simulateResult.allowed.join(", ") : "nothing"}
              </div>
              {#if simulateResult.unavailableReason}
                <div>
                  <span class="font-semibold text-[var(--ellmgate-text)]">Server reported as unusable:</span>
                  {simulateResult.unavailableReason}
                </div>
              {/if}
              {#each simulateResult.denied as entry}
                <div>{entry.wireName} — {entry.reason}</div>
              {/each}
            </div>
          {/if}
        </div>
        {#if server}
          <div id="tool-captures"><McpToolCallCaptures serverId={server.id} capturePayloads={server.capturePayloads === true} /></div>
        {/if}
      {/if}
    </div>
  </fieldset>
    <div class="mt-6 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
      <button class="btn-secondary" type="button" disabled={saving} onclick={() => goto("/mcp-servers")}>Cancel</button>
      <button class="btn-primary" type="button" disabled={saving || loading} onclick={() => void saveAccess()}>
        {#if saving}
          <Loader2 class="h-4 w-4 animate-spin" />
        {/if}
        Save access
      </button>
    </div>
  {/if}
</div>
