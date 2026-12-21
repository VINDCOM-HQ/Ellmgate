<script lang="ts">
  import { consoleFetch } from "#lib/console-fetch.ts"
  import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
  import { onMount } from "svelte"
  import Sheet from "#lib/components/Sheet.svelte"
  import { page } from "$app/state"
  import AuditEventList from "#lib/components/audit/AuditEventList.svelte"
  import DeviceReportingCard from "#lib/components/audit/DeviceReportingCard.svelte"
  import AuditDestinationsCard from "#lib/components/audit/AuditDestinationsCard.svelte"
  import { CircleHelp, ShieldAlert, ShieldCheck } from "@lucide/svelte"
  import {
    canVerifyAuditTrail,
    chainBreakText,
    chainReportTitle,
    devicesWithGaps,
    gapRangeText,
    gapSummaryText,
    readAuditGaps,
    readChainReport,
    type AuditGaps,
    type ChainReport,
  } from "#lib/components/audit/audit-trail-view.ts"

  let showHelp = $state(false)
  let gaps = $state<AuditGaps | null>(null)
  let verifying = $state(false)
  let verifyError = $state<string | null>(null)
  let chainReport = $state<ChainReport | null>(null)
  const canVerify = $derived(canVerifyAuditTrail(page.data.permissionFlags))
  const gapDevices = $derived(gaps ? devicesWithGaps(gaps) : [])

  async function verifyChain() {
    verifying = true
    verifyError = null
    try {
      const response = await consoleFetch("/api/v1/audit-trail/verifications", { method: "POST" })
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        verifyError = errorMessageOf(body, "Verification failed")
        return
      }
      chainReport = readChainReport(body)
    } catch {
      verifyError = "Verification failed"
    } finally {
      verifying = false
    }
  }

  onMount(async () => {
    try {
      const gapsResponse = await consoleFetch("/api/v1/audit-trail/gaps")
      if (gapsResponse.ok) gaps = readAuditGaps(await gapsResponse.json())
    } catch {
      gaps = null
    }
  })
</script>

<svelte:head>
  <title>Audit Trail - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <div class="flex items-center justify-between">
    <div>
      <h1 class="text-2xl font-semibold text-[var(--ellmgate-text)]">Audit Trail</h1>
      <p class="mt-1 text-sm text-[var(--ellmgate-text-secondary)]">Hash-chain verification and agent sequence gaps over the append-only audit log, with the same event list as the Audit Log page.</p>
    </div>
    <div class="flex items-center gap-3">
      {#if canVerify}
        <button class="btn-secondary text-sm" onclick={verifyChain} disabled={verifying}>
          <ShieldCheck class="h-4 w-4" />
          {verifying ? "Verifying..." : "Verify audit trail"}
        </button>
      {/if}
      <button class="icon-btn order-last" onclick={() => { showHelp = true }} aria-label="Help" title="About the audit log">
        <CircleHelp class="h-4 w-4" />
      </button>
    </div>
  </div>

  {#if verifyError}
    <div class="card p-4" role="alert">
      <p class="text-sm text-[var(--destructive)]">{verifyError}</p>
    </div>
  {/if}

  {#if chainReport}
    <div class="card p-4" role="status" data-testid="audit-chain-report">
      <div class="flex items-center gap-2 mb-3">
        {#if chainReport.ok}
          <ShieldCheck class="h-4 w-4 text-[var(--ellmgate-success)]" />
        {:else}
          <ShieldAlert class="h-4 w-4 text-[var(--destructive)]" />
        {/if}
        <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">{chainReportTitle(chainReport)}</h2>
      </div>
      {#if !chainReport.chainStarted}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">The hash chain has not started yet. It starts with the next audit event.</p>
      {:else}
        <ul class="space-y-1 text-sm text-[var(--ellmgate-text-secondary)]">
          <li>{chainReport.checkedRows} chained rows checked (sequence {chainReport.firstSeq ?? "-"} to {chainReport.lastSeq}).</li>
          <li>{chainReport.signaturesChecked} signatures verified.</li>
          {#if chainReport.prunedThroughSeq > 0}
            <li>Rows up to sequence {chainReport.prunedThroughSeq} were removed by retention.</li>
          {/if}
          {#if chainReport.preChainRows > 0}
            <li>{chainReport.preChainRows} older rows predate the chain and are not covered.</li>
          {/if}
          {#if chainReport.headHash}
            <li class="font-mono text-xs break-all">Head hash: {chainReport.headHash}</li>
          {/if}
        </ul>
      {/if}
      {#if chainReport.brokenAt}
        <p class="mt-3 text-sm text-[var(--destructive)]">
          {chainBreakText(chainReport.brokenAt)}
        </p>
      {/if}
    </div>
  {/if}

  {#if gaps}
    <div class="card p-4">
      <div class="flex items-center gap-2 mb-3">
        <ShieldAlert class="h-4 w-4 text-[var(--ellmgate-warning)]" aria-hidden="true" />
        <h2 class="text-sm font-semibold text-[var(--ellmgate-text)]">PEP Integrity</h2>
      </div>
      <p class="text-sm text-[var(--ellmgate-text-secondary)] mb-3">
        {gapSummaryText(gaps)}
      </p>
      {#if gapDevices.length > 0}
        <div class="space-y-2 text-sm">
          {#each gapDevices as device (device.deviceId)}
            <div class="rounded border border-[var(--ellmgate-border)] p-3">
              <p class="font-mono text-xs mb-1">{device.deviceId}</p>
              {#each device.gaps as gap (gap.missingFrom)}
                <p class="text-[var(--ellmgate-text-secondary)]">{gapRangeText(gap)}</p>
              {/each}
            </div>
          {/each}
        </div>
      {:else}
        <p class="text-sm text-[var(--ellmgate-text-secondary)]">No sequence gaps detected.</p>
      {/if}
    </div>
  {/if}

  <DeviceReportingCard />

  <AuditDestinationsCard />

  <AuditEventList />
</div>

<Sheet bind:open={showHelp} title="Audit Log" width="2xl">
  {#snippet content()}
    <div class="px-6 py-5 space-y-6 text-sm text-[var(--ellmgate-text)]">
      <p>
        The audit log is an append-only, tenant-scoped trail for compliance and security review. The database refuses
        edits, and deletes are refused except for the retention sweep, which removes entries older than the retention
        period (at least 365 days). It aggregates events from the admin console, the inference gateway, and connected agents.
      </p>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Tamper evidence</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          Each entry is linked to the one before it by a SHA-256 hash chain and carries an HMAC signature with the
          signed timestamp. The console never writes an unsigned entry: if the signing key is unavailable, the action
          fails instead. <strong class="text-[var(--ellmgate-text-secondary)]">Verify audit trail</strong>
          recomputes the chain and signatures and reports the first broken link, including an unsigned entry or a
          signing key that cannot be loaded. Entries written before the chain was
          introduced are counted but not covered. The chain detects changes, insertions and deletions made after the
          fact; it does not stop a database superuser from rewriting the whole trail, so keep a copy of the reported head
          hash outside the console (or forward the trail to your SIEM) to anchor it.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Event sources</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Admin console</strong> — configuration changes
            (models, policies, roles, security settings, etc.). Actions are typically <strong class="text-[var(--ellmgate-text-secondary)]">create</strong>,
            <strong class="text-[var(--ellmgate-text-secondary)]">update</strong>, or <strong class="text-[var(--ellmgate-text-secondary)]">delete</strong> on a named resource type.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Gateway chat</strong> — each LLM request through the
            inference gateway is logged as <strong class="text-[var(--ellmgate-text-secondary)]">gateway.chat.&lt;outcome&gt;</strong>
            (success, error, cancelled, policy_denied, quota_exceeded) with resource <strong class="text-[var(--ellmgate-text-secondary)]">llm_chat</strong>.
            The resource ID is the request/trace ID.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Agent PEP</strong> — policy enforcement on devices
            (tool allow/deny, auth, security detections, session lifecycle). Actions use the
            <strong class="text-[var(--ellmgate-text-secondary)]">agent.&lt;category&gt;.&lt;action&gt;</strong> prefix with resource
            <strong class="text-[var(--ellmgate-text-secondary)]">agent_pep</strong>. Prompt or file contents are never stored.
          </li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">PEP Integrity</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          When agent PEP events are present, the panel above the table checks per-device sequence numbers for gaps.
          A gap means one or more local enforcement events never reached the central trail (offline agent, upload
          failure, or buffer overflow). Investigate affected devices if missing events appear — silent loss of
          compliance evidence is a security concern.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Device reporting and audit destinations</h3>
        <p class="text-[var(--ellmgate-text-secondary)]">
          With an audit export licence you choose where enrolled devices write their audit events: the admin console,
          the device's OS log, or both, for every device or per enrolment token. Devices set to OS log only send the
          console signed reports of the sequences they wrote instead of the records, so the gap check counts those
          sequences as received. A device whose last report is more than 24 hours old is marked silent.
        </p>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Column reference</h3>
        <div class="rounded-lg border border-[var(--ellmgate-border)] overflow-hidden">
          <table class="w-full text-left text-sm">
            <thead class="bg-[var(--ellmgate-background)]"><tr><th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)] w-[100px]">Column</th><th class="px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--ellmgate-text-secondary)]">Description</th></tr></thead>
            <tbody class="divide-y divide-[var(--ellmgate-border)]">
              <tr><td class="px-4 py-2.5 font-medium align-top">Time</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">When the event was recorded (server time).</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Actor</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Admin user email for console actions, or the attributed user or device actor for gateway and agent events.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Source</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]"><strong class="text-[var(--ellmgate-text-secondary)]">Console admin</strong> for admin actions, <strong class="text-[var(--ellmgate-text-secondary)]">Device</strong> for agent policy events, <strong class="text-[var(--ellmgate-text-secondary)]">Gateway</strong> for gateway events.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Action</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Fully qualified event name.</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">Resource</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Affected resource type and ID prefix (for example <strong class="text-[var(--ellmgate-text-secondary)]">llm_chat</strong> / request ID, <strong class="text-[var(--ellmgate-text-secondary)]">policies</strong> / policy UUID).</td></tr>
              <tr><td class="px-4 py-2.5 font-medium align-top">IP address</td><td class="px-4 py-2.5 text-[var(--ellmgate-text-secondary)]">Client IP when available (mainly admin console and gateway requests).</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Filtering and paging</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li><strong class="text-[var(--ellmgate-text-secondary)]">From</strong> and <strong class="text-[var(--ellmgate-text-secondary)]">To</strong> limit the time window, both inclusive.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Actor</strong> matches part of an email, or an exact user ID.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Action</strong> matches the start of the action name, for example <strong class="text-[var(--ellmgate-text-secondary)]">agent.tool_call.</strong> or <strong class="text-[var(--ellmgate-text-secondary)]">gateway.chat.error</strong>.</li>
          <li><strong class="text-[var(--ellmgate-text-secondary)]">Source</strong> keeps only console admin, device or gateway events.</li>
          <li>The list shows 50 events at a time, newest first. <strong class="text-[var(--ellmgate-text-secondary)]">Load older events</strong> fetches the next page. Every read of the list is itself recorded.</li>
        </ul>
      </div>

      <div>
        <h3 class="font-semibold text-[var(--ellmgate-text)] mb-3">Correlating with other views</h3>
        <ul class="space-y-1.5 list-disc list-inside text-[var(--ellmgate-text-secondary)]">
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Observability</strong> — open a session detail page
            for correlated gateway traces, tool-call counts, and an Audit tab filtered to that session.
          </li>
          <li>
            <strong class="text-[var(--ellmgate-text-secondary)]">Usage &amp; Limits</strong> — fleet-level latency and gateway
            error rate; audit trail shows individual failed request IDs.
          </li>
        </ul>
      </div>
    </div>
  {/snippet}
  {#snippet footer()}
    <div class="px-6 py-4 flex justify-end"><button class="btn-primary" onclick={() => { showHelp = false }}>Got it</button></div>
  {/snippet}
</Sheet>
