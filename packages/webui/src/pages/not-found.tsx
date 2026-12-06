import { onCleanup, onMount } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { AuthCard, AuthShell } from "@/components/auth-shell"
import { isExpired, loadTokens } from "@/utils/enterprise-tokens"
import { notFoundView } from "@/utils/http-status-view"
import { applyForcedLoginDark } from "@/utils/webui-theme"

const ROBOTS_CONTENT = "noindex, nofollow"

function hasLiveSession(): boolean {
  const tokens = loadTokens()
  return tokens !== null && !isExpired(tokens)
}

function addRobotsMeta(): HTMLMetaElement {
  const meta = document.createElement("meta")
  meta.name = "robots"
  meta.content = ROBOTS_CONTENT
  document.head.appendChild(meta)
  return meta
}

export default function NotFoundPage() {
  const goTo = useNavigate()
  const view = notFoundView(hasLiveSession())

  onMount(() => {
    applyForcedLoginDark()
    const previousTitle = document.title
    document.title = `${view.title} · Ellmgate`
    const robots = addRobotsMeta()
    onCleanup(() => {
      robots.remove()
      document.title = previousTitle
    })
  })

  return (
    <AuthShell>
      <AuthCard title={view.title} body={view.description}>
        <button
          type="button"
          data-component="auth-button"
          data-look="primary"
          onClick={() => goTo(view.href, { replace: true })}
        >
          <span>{view.actionLabel}</span>
        </button>
      </AuthCard>
    </AuthShell>
  )
}
