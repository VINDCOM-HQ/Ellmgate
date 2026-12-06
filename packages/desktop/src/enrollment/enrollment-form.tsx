import { createSignal, For, Show } from "solid-js"
import { t } from "../l10n"
import { AuthField, AuthSecretField } from "../auth-field"
import { AuthButton } from "../auth-ui"
import { runEnrollment, showEnrollmentNotice } from "./service"

type EnrolMethod = "link" | "console"

const METHODS: readonly {
  method: EnrolMethod
  label: "desktop.enrollment.form.useLink" | "desktop.enrollment.form.useConsole"
}[] = [
  { method: "link", label: "desktop.enrollment.form.useLink" },
  { method: "console", label: "desktop.enrollment.form.useConsole" },
]

function MethodSwitch(props: { value: EnrolMethod; onChange: (method: EnrolMethod) => void; disabled: boolean }) {
  return (
    <div data-component="auth-segmented">
      <For each={METHODS}>
        {(option) => (
          <button
            type="button"
            data-slot="auth-segment"
            aria-pressed={props.value === option.method}
            disabled={props.disabled}
            onClick={() => props.onChange(option.method)}
          >
            {t(option.label)}
          </button>
        )}
      </For>
    </div>
  )
}

export function EnrollmentForm() {
  const [method, setMethod] = createSignal<EnrolMethod>("link")
  const [link, setLink] = createSignal("")
  const [consoleUrl, setConsoleUrl] = createSignal("")
  const [token, setToken] = createSignal("")
  const [submitting, setSubmitting] = createSignal(false)

  const request = () => {
    if (method() === "link") {
      const pastedLink = link().trim()
      return pastedLink ? ({ kind: "link", link: pastedLink } as const) : null
    }
    const typedConsole = consoleUrl().trim()
    const typedToken = token().trim()
    return typedConsole && typedToken
      ? ({ kind: "console", consoleUrl: typedConsole, token: typedToken } as const)
      : null
  }

  const submit = async () => {
    if (submitting()) return
    const chosen = request()
    if (!chosen) {
      showEnrollmentNotice({ tone: "error", key: "desktop.enrollment.form.missing" })
      return
    }
    setSubmitting(true)
    try {
      await runEnrollment(chosen)
    } finally {
      setLink("")
      setToken("")
      setSubmitting(false)
    }
  }

  return (
    <form
      data-component="auth-form"
      data-form="enrollment-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <MethodSwitch value={method()} onChange={setMethod} disabled={submitting()} />
      <Show
        when={method() === "console"}
        fallback={
          <AuthSecretField
            label={t("desktop.enrollment.form.link")}
            icon="link"
            autocomplete="one-time-code"
            placeholder={t("desktop.enrollment.form.linkPlaceholder")}
            value={link()}
            onInput={setLink}
            disabled={submitting()}
            field="enrollment-link"
          />
        }
      >
        <AuthField
          label={t("desktop.enrollment.form.console")}
          type="url"
          icon="server"
          autocomplete="off"
          placeholder={t("desktop.enrollment.form.consolePlaceholder")}
          value={consoleUrl()}
          onInput={setConsoleUrl}
          disabled={submitting()}
          field="enrollment-console"
        />
        <AuthSecretField
          label={t("desktop.enrollment.form.token")}
          icon="file-key"
          autocomplete="one-time-code"
          value={token()}
          onInput={setToken}
          disabled={submitting()}
          field="enrollment-token"
        />
      </Show>
      <AuthButton type="submit" busy={submitting()} busyLabel={t("desktop.enrollment.form.submitting")}>
        {t("desktop.enrollment.form.submit")}
      </AuthButton>
    </form>
  )
}
