<script lang="ts">
  import {
    auditBadgeClasses,
    auditVisualKind,
    formatAuditActor,
    formatAuditDetail,
    formatAuditTitle,
    type AuditActivityEntry,
  } from "#lib/utils/audit-display.ts"
  import { Clock, LogIn, LogOut, Plus, Pencil, Trash2, Eye, Shield, MessageSquare, Activity } from "@lucide/svelte"
  import type { Component } from "svelte"

  let {
    entries = [] as AuditActivityEntry[],
    loading = false,
    formatTime,
  }: {
    entries?: AuditActivityEntry[]
    loading?: boolean
    formatTime: (iso: string) => string
  } = $props()

  const iconForKind: Record<string, Component> = {
    auth: LogIn,
    create: Plus,
    update: Pencil,
    delete: Trash2,
    read: Eye,
    security: Shield,
    chat: MessageSquare,
    default: Activity,
  }

  function iconForEntry(entry: AuditActivityEntry): Component {
    if (entry.action === "logout") return LogOut
    return iconForKind[auditVisualKind(entry)] ?? Activity
  }
</script>

{#if loading}
  <div class="space-y-3">
    {#each Array(5) as _}
      <div class="flex items-center gap-3 animate-pulse py-1">
        <div class="h-9 w-9 rounded-lg bg-[color-mix(in_srgb,var(--ellmgate-text)_10%,transparent)]"></div>
        <div class="flex-1 space-y-1.5">
          <div class="h-3.5 w-2/3 rounded bg-[color-mix(in_srgb,var(--ellmgate-text)_10%,transparent)]"></div>
          <div class="h-2.5 w-1/2 rounded bg-[color-mix(in_srgb,var(--ellmgate-surface)_70%,var(--ellmgate-background))]"></div>
        </div>
      </div>
    {/each}
  </div>
{:else if entries.length === 0}
  <div class="flex flex-col items-center justify-center pb-4 pt-2 text-center">
    <Clock class="h-10 w-10 text-[var(--ellmgate-text-secondary)] mb-3" />
    <p class="text-sm text-[var(--ellmgate-text-secondary)]">No recent activity to display.</p>
  </div>
{:else}
  <div class="divide-y divide-[var(--ellmgate-border)]">
    {#each entries as entry}
      {@const kind = auditVisualKind(entry)}
      {@const EntryIcon = iconForEntry(entry)}
      {@const detail = formatAuditDetail(entry)}
      <div class="flex items-start justify-between gap-4 py-3.5 group">
        <div class="flex items-start gap-3 min-w-0">
          <span
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg {auditBadgeClasses(kind)}"
            title={entry.action}
          >
            <EntryIcon class="h-4 w-4" />
          </span>
          <div class="min-w-0 pt-0.5">
            <p class="text-sm font-medium text-[var(--ellmgate-text)] leading-snug">
              {formatAuditTitle(entry)}
            </p>
            <p class="text-xs text-[var(--ellmgate-text-secondary)] mt-0.5 truncate">
              {formatAuditActor(entry)}
              {#if detail}
                <span class="text-[var(--ellmgate-text-secondary)]"> · </span>
                <span class="text-[var(--ellmgate-text-secondary)]">{detail}</span>
              {/if}
            </p>
          </div>
        </div>
        <time
          datetime={entry.createdAt}
          class="text-xs text-[var(--ellmgate-text-secondary)] shrink-0 pt-1 tabular-nums"
          title={new Date(entry.createdAt).toLocaleString()}
        >
          {formatTime(entry.createdAt)}
        </time>
      </div>
    {/each}
  </div>
{/if}
