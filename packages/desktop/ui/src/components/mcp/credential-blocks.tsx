import { Show, createMemo, type JSX, type ParentProps } from "solid-js"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { useLocale } from "@/context/locale/locale"
import { mcpAuthorisationView, type McpAuthorisationOutcome, type McpAuthorisationStatus } from "./authorisation"
import { mcpToneClass } from "./presentation"
import { mcpRevocationView, type McpRevocationOutcome } from "./revocation"

function CredentialPanel(props: ParentProps<{ title: string; description: string }>) {
  return (
    <div class="flex flex-col gap-2 p-2 rounded-md bg-inset">
      <span class="type-label-sm text-foreground">{props.title}</span>
      <span class="type-body-sm text-muted-foreground">{props.description}</span>
      {props.children}
    </div>
  )
}

function OutcomeText(props: { refused: boolean; children: JSX.Element }) {
  return (
    <span class={`break-words type-body-sm ${props.refused ? mcpToneClass("critical") : "text-muted-foreground"}`}>
      {props.children}
    </span>
  )
}

export function AuthoriseBlock(props: {
  outcome?: McpAuthorisationOutcome
  busy: boolean
  disabled: boolean
  onStart: () => void
}) {
  const i18n = useLocale()
  const view = createMemo(() => mcpAuthorisationView(props.outcome, props.busy))
  const describe = (status: McpAuthorisationStatus) =>
    status.kind === "launched"
      ? i18n.t("mcpPanel.authorise.launched", { expiry: status.expiry })
      : i18n.t(status.messageKey)

  return (
    <CredentialPanel title={i18n.t("mcpPanel.authorise.title")} description={i18n.t("mcpPanel.authorise.description")}>
      <Show when={view().status}>
        {(status) => <OutcomeText refused={status().kind === "refused"}>{describe(status())}</OutcomeText>}
      </Show>
      <Button look="outlined" size="sm" class="self-start" disabled={props.disabled} onClick={() => props.onStart()}>
        {i18n.t(view().actionKey)}
      </Button>
    </CredentialPanel>
  )
}

export function RevokeBlock(props: {
  name: string
  outcome?: McpRevocationOutcome
  busy: boolean
  disabled: boolean
  armed: boolean
  onArm: () => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const i18n = useLocale()
  const view = createMemo(() => mcpRevocationView(props.outcome, props.busy))

  const armButton = () => (
    <Button look="outlined" size="sm" class="self-start" disabled={props.disabled} onClick={() => props.onArm()}>
      {i18n.t(view().actionKey)}
    </Button>
  )

  return (
    <CredentialPanel title={i18n.t("mcpPanel.revoke.title")} description={i18n.t("mcpPanel.revoke.description")}>
      <Show when={view().status}>
        {(status) => <OutcomeText refused={status().kind === "refused"}>{i18n.t(status().messageKey)}</OutcomeText>}
      </Show>
      <Show when={props.armed} fallback={armButton()}>
        <OutcomeText refused>{i18n.t("mcpPanel.revoke.confirm", { name: props.name })}</OutcomeText>
        <div class="flex items-center gap-2">
          <Button look="outlined" size="sm" disabled={props.disabled} onClick={() => props.onConfirm()}>
            {i18n.t("mcpPanel.revoke.confirm.action")}
          </Button>
          <Button look="quiet" size="sm" onClick={() => props.onCancel()}>
            {i18n.t("mcpPanel.revoke.confirm.cancel")}
          </Button>
        </div>
      </Show>
    </CredentialPanel>
  )
}
