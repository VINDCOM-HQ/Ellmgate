<script lang="ts">
  import { page } from "$app/state"
  import PageHeader from "#lib/components/PageHeader.svelte"
  import AuditEventList from "#lib/components/audit/AuditEventList.svelte"
  import AuditDropNotice from "#lib/components/audit/AuditDropNotice.svelte"
  import { initialAuditLogFilters } from "#lib/components/audit/audit-log-query.ts"
</script>

<svelte:head>
  <title>Audit Log - {page.data.branding?.appName ?? "Admin Console"}</title>
</svelte:head>

<div class="space-y-6">
  <PageHeader
    title="Audit Log"
    description="Read-only list of console admin actions, device policy events and gateway events, newest first. Every edition records these events."
  />
  <AuditDropNotice />
  {#key page.url.search}
    <AuditEventList initialFilters={initialAuditLogFilters(page.url.searchParams)} />
  {/key}
  <p class="text-xs text-[var(--ellmgate-text-secondary)]">
    Viewing this list is itself recorded. Trail verification, gap reports and SIEM export are on the Enterprise Audit
    Trail page.
  </p>
</div>
