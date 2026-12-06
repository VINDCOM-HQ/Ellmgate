import { Show } from "solid-js"
import type { EnterpriseConfigContextValue, EnterpriseUser } from "@/context/enterprise-config"
import { logout } from "@/utils/auth-actions"
import { userInitials } from "@/app-helpers"
import { WebuiAppearanceThemeRow } from "@/components/webui-appearance-theme-row"
import { SolarLogout2 } from "@/components/solar-linear-icons"

export function SidebarDetailsPanelContent(props: {
  serverUrl: () => string
  enterprise: EnterpriseConfigContextValue | undefined
  outerRole?: "tabpanel" | "region"
}) {
  const outerRole = () => props.outerRole ?? "tabpanel"
  return (
    <div class="flex flex-col gap-3 type-body text-foreground" role={outerRole()}>
      <WebuiAppearanceThemeRow />
      <div class="h-px bg-border" />
      <p>
        <span class="text-foreground">API</span>{" "}
        <span class="break-all font-mono text-11-regular">{props.serverUrl()}</span>
      </p>
      <Show when={props.enterprise}>
        {(e) => (
          <p>
            <span class="text-foreground">Admin</span>{" "}
            <span class="break-all font-mono text-11-regular">{e().state.adminConsoleUrl}</span>
          </p>
        )}
      </Show>
      <Show when={props.enterprise}>
        {(e) => (
          <p>
            <span class="text-foreground">Account</span>{" "}
            <span class="break-all font-mono text-11-regular">{e().state.user.email}</span>
            <span class="text-subtle-foreground"> · Enterprise SSO</span>
          </p>
        )}
      </Show>
      <p>
        {props.enterprise ? (
          <>
            To sign in again or switch accounts, use <span class="text-foreground">Log out</span> below, then open{" "}
            <a href="/login" class="text-foreground underline hover:opacity-80">
              /login
            </a>
            .
          </>
        ) : (
          <>
            Local-only — preview{" "}
            <a href="/login" class="text-foreground underline hover:opacity-80">
              /login
            </a>{" "}
            or set <code class="webui-code-inline">VITE_ELLMGATE_ADMIN_CONSOLE_URL</code> for Enterprise SSO.
          </>
        )}
      </p>
    </div>
  )
}

export function UserProfilePanel(props: { user: EnterpriseUser; onClose: () => void }) {
  const companyLabel = () => {
    const email = props.user.email.trim()
    const domain = email.split("@")[1]?.toLowerCase() ?? ""
    const parts = domain.split(".").filter(Boolean)
    if (parts.length === 0) return email
    const DROP = new Set([
      "com",
      "net",
      "org",
      "edu",
      "gov",
      "co",
      "io",
      "app",
      "dev",
      "ai",
      "au",
      "uk",
      "us",
      "ca",
      "nz",
      "za",
      "ie",
      "de",
      "fr",
      "es",
      "it",
      "nl",
      "se",
      "no",
      "dk",
      "fi",
      "ch",
    ])
    const kept = parts.filter((p) => !DROP.has(p))
    const base = (kept[0] ?? parts[0] ?? "").trim()
    if (!base) return email
    return base
      .replace(/[-_]+/g, " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w.slice(0, 1).toUpperCase() + w.slice(1))
      .join(" ")
  }

  return (
    <div class="flex flex-col py-1" role="menu">
      <div class="flex items-center gap-3 px-3 pb-3 pt-2">
        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-(--webui-raised-strong) text-13-medium text-foreground">
          {userInitials(props.user.displayName, props.user.email)}
        </div>
        <div class="min-w-0 flex-1">
          <p class="truncate text-[13px] font-medium leading-snug text-foreground">
            {props.user.displayName || props.user.email}
          </p>
          <p class="truncate text-[11px] leading-snug text-subtle-foreground" title={props.user.email}>
            {companyLabel()}
          </p>
        </div>
      </div>

      <WebuiAppearanceThemeRow />
      <div class="mx-3 h-px bg-border" />

      <div class="mx-3 h-px bg-border" />

      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 rounded-none border-0 bg-transparent px-3 py-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-[color:var(--webui-hover-subtle)] hover:text-foreground"
        onClick={() => {
          props.onClose()
          void logout()
        }}
      >
        <SolarLogout2 class="h-4 w-4 shrink-0 text-subtle-foreground" />
        Sign out
      </button>
    </div>
  )
}
