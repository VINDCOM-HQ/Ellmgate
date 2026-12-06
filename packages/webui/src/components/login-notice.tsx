import { Match, Switch, type ParentProps } from "solid-js"
import { SolarCheckCircle, SolarDangerCircle, SolarInfoCircle } from "@/components/solar-linear-icons"

export type LoginNoticeTone = "error" | "info" | "success"

export function LoginNotice(props: ParentProps<{ readonly tone: LoginNoticeTone }>) {
  return (
    <div data-component="auth-notice" data-tone={props.tone} role={props.tone === "error" ? "alert" : "status"}>
      <span data-slot="auth-notice-icon" aria-hidden="true">
        <Switch fallback={<SolarInfoCircle size={16} />}>
          <Match when={props.tone === "error"}>
            <SolarDangerCircle size={16} />
          </Match>
          <Match when={props.tone === "success"}>
            <SolarCheckCircle size={16} />
          </Match>
        </Switch>
      </span>
      <div>{props.children}</div>
    </div>
  )
}
