import { post } from "./vscode-api"
import { logoMark } from "./logo"
import { panelFailureText } from "./panel-failure-text"
import { CircleAlertIcon, PlusIcon, RefreshIcon } from "./icons"

export const CHAT_GUIDE_URL = "https://docs.ellmgate.ai/vscode/chat-panel/"

export function StartHero() {
  return (
    <div class="eg-start-hero">
      <img class="eg-start-logo" src={logoMark} alt="" draggable={false} />
      <h1 class="eg-start-title">What are we working on?</h1>
      <p class="eg-start-hint">
        Ask anything, or select code and run <kbd>Add Selection to Chat</kbd>.{" "}
        <a class="eg-link" href={CHAT_GUIDE_URL}>
          Chat guide
        </a>
      </p>
    </div>
  )
}

export function TranscriptUnavailable(props: { sessionId?: string }) {
  const retry = props.sessionId
  return (
    <div class="eg-failure-wrap eg-view-enter">
      <section class="eg-failure" aria-labelledby="eg-failure-title">
        <span class="eg-tone-badge eg-tone-badge--lg" data-tone="error">
          <CircleAlertIcon size={18} />
        </span>
        <div role="alert">
          <h2 class="eg-failure-title" id="eg-failure-title">
            {panelFailureText("session_load_failed")}
          </h2>
          <p class="eg-failure-text">It may have been removed, or it can no longer be opened here.</p>
        </div>
        <div class="eg-failure-actions">
          <button type="button" class="eg-btn eg-btn--primary" onClick={() => post({ type: "newSession" })}>
            <PlusIcon size={14} />
            New chat
          </button>
          {retry ? (
            <button
              type="button"
              class="eg-btn eg-btn--ghost"
              onClick={() => post({ type: "selectSession", sessionId: retry })}
            >
              <RefreshIcon size={14} />
              Try again
            </button>
          ) : null}
        </div>
      </section>
    </div>
  )
}
