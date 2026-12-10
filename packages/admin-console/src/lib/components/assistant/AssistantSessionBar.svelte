<script lang="ts">
  import { onMount } from "svelte"
  import { Eraser, History, Pencil, Plus, Trash2 } from "@lucide/svelte"
  import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"

  let {
    sessions,
    activeId,
    busy,
    canClear,
    canStart,
    listVisible = $bindable(false),
    historyOpen = $bindable(false),
    onNew,
    onChoose,
    onClear,
    onDelete,
    onRename,
  }: {
    sessions: readonly AssistantApi.Session[]
    activeId: string | null
    busy: boolean
    canClear: boolean
    canStart: boolean
    listVisible?: boolean
    historyOpen?: boolean
    onNew: () => void
    onChoose: (sessionId: string) => void
    onClear: () => void
    onDelete: (sessionId: string) => void
    onRename: (sessionId: string, title: string) => void
  } = $props()

  let confirmClear = $state(false)
  let confirmDeleteId = $state<string | null>(null)
  let renamingId = $state<string | null>(null)
  let renameDraft = $state("")

  const deleteTarget = $derived(sessions.find((session) => session.id === confirmDeleteId) ?? null)
  const activeSession = $derived(sessions.find((session) => session.id === activeId) ?? null)
  const historyListVisible = $derived(historyOpen && !confirmClear && deleteTarget === null)

  $effect(() => {
    listVisible = historyListVisible
  })

  function whenLabel(iso: string): string {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ""
    return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  }

  function closePrompts(): void {
    confirmClear = false
    confirmDeleteId = null
    renamingId = null
  }

  function beginRename(session: AssistantApi.Session): void {
    renamingId = session.id
    renameDraft = session.title
  }

  function commitRename(): void {
    const title = renameDraft.trim()
    const id = renamingId
    if (!id || !title) return
    renamingId = null
    onRename(id, title)
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return
    if (renamingId || confirmClear || confirmDeleteId) {
      closePrompts()
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (historyOpen) {
      historyOpen = false
      event.preventDefault()
      event.stopPropagation()
    }
  }

  onMount(() => {
    window.addEventListener("keydown", onKeydown, true)
    return () => window.removeEventListener("keydown", onKeydown, true)
  })
</script>

<div class="console-assistant-session-bar">
  {#if confirmClear}
    <p class="console-assistant-session-confirm">
      Clear messages in “{activeSession?.title ?? "this chat"}”? The chat stays in History.
    </p>
    <button
      type="button"
      class="console-assistant-session-btn console-assistant-session-btn--commit"
      disabled={busy}
      onclick={() => {
        confirmClear = false
        onClear()
      }}
    >
      Clear
    </button>
    <button type="button" class="console-assistant-session-btn console-assistant-session-btn--text" onclick={closePrompts}>
      Cancel
    </button>
  {:else if deleteTarget}
    <p class="console-assistant-session-confirm">
      Delete “{deleteTarget.title}”{deleteTarget.updatedAt ? `, ${whenLabel(deleteTarget.updatedAt)}` : ""}? This removes
      the chat.
    </p>
    <button
      type="button"
      class="console-assistant-session-btn console-assistant-session-btn--commit"
      disabled={busy}
      onclick={() => {
        const id = deleteTarget.id
        confirmDeleteId = null
        onDelete(id)
      }}
    >
      Delete
    </button>
    <button type="button" class="console-assistant-session-btn console-assistant-session-btn--text" onclick={closePrompts}>
      Cancel
    </button>
  {:else}
    <button
      type="button"
      class="console-assistant-session-btn"
      aria-label="New chat"
      title="New chat"
      disabled={busy || !canStart}
      onclick={() => {
        historyOpen = false
        onNew()
      }}
    >
      <Plus class="h-4 w-4" />
    </button>
    <button
      type="button"
      class="console-assistant-session-btn"
      aria-label="History"
      title="History"
      aria-expanded={historyOpen}
      onclick={() => {
        historyOpen = !historyOpen
      }}
    >
      <History class="h-4 w-4" />
    </button>
    <button
      type="button"
      class="console-assistant-session-btn console-assistant-session-btn--quiet-danger"
      aria-label="Clear current chat"
      title="Clear current chat"
      disabled={busy || !canClear}
      onclick={() => {
        confirmClear = true
      }}
    >
      <Eraser class="h-4 w-4" />
    </button>
    <button
      type="button"
      class="console-assistant-session-btn console-assistant-session-btn--quiet-danger"
      aria-label="Delete current chat"
      title="Delete current chat"
      disabled={busy || !activeId}
      onclick={() => {
        if (activeId) confirmDeleteId = activeId
      }}
    >
      <Trash2 class="h-4 w-4" />
    </button>
  {/if}
</div>

{#if historyListVisible}
  <div class="console-assistant-session-list" role="listbox" aria-label="Assistant chats">
    {#each sessions as session (session.id)}
      <div class="console-assistant-session-row">
        {#if renamingId === session.id}
          <form
            class="console-assistant-session-rename"
            onsubmit={(event) => {
              event.preventDefault()
              commitRename()
            }}
          >
            <input
              class="console-assistant-session-rename-input"
              bind:value={renameDraft}
              maxlength="80"
              aria-label="Chat name"
              autofocus
              onkeydown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation()
                  renamingId = null
                }
              }}
            />
          </form>
        {:else}
          <button
            type="button"
            class="console-assistant-session-pick"
            role="option"
            aria-selected={session.id === activeId}
            disabled={busy}
            onclick={() => {
              historyOpen = false
              onChoose(session.id)
            }}
          >
            <span class="console-assistant-session-title">{session.title}</span>
            <span class="console-assistant-session-when">{whenLabel(session.updatedAt)}</span>
          </button>
        {/if}
        <button
          type="button"
          class="console-assistant-session-btn"
          aria-label="Rename {session.title}"
          title="Rename"
          disabled={busy}
          onclick={() => {
            beginRename(session)
          }}
        >
          <Pencil class="h-4 w-4" />
        </button>
        <button
          type="button"
          class="console-assistant-session-btn console-assistant-session-btn--quiet-danger"
          aria-label="Delete {session.title}, {whenLabel(session.updatedAt)}"
          title="Delete {session.title}"
          disabled={busy}
          onclick={() => {
            confirmDeleteId = session.id
          }}
        >
          <Trash2 class="h-4 w-4" />
        </button>
      </div>
    {:else}
      <p class="console-assistant-session-empty">No earlier chats</p>
    {/each}
  </div>
{/if}
