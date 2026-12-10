import { Show } from "solid-js"
import type { ExecutionStatus } from "@ellmgate-ai/sdk"
import { Button } from "@ellmgate-ai/ui/controls/button"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Card } from "@ellmgate-ai/ui/layout/card"
import {
  actionKey,
  elevatedBanner,
  type HoldView,
  type PolicyChoice,
  type PolicyStop,
} from "@/context/policy/policy-outcome"

type Translate = (key: string, vars?: Record<string, string | number | boolean>) => string

const actionText = (t: Translate, action: string | undefined) => t(actionKey(action))

export type PolicyChoices = {
  busy: boolean
  retryOffered: boolean
  onChoose: (choice: PolicyChoice) => void
}

function PolicyChoiceButtons(props: { choices: PolicyChoices; held: boolean; t: Translate }) {
  return (
    <div role="group" aria-label={props.t("policy.choices.label")} class="flex flex-wrap justify-end gap-2">
      <Show when={props.choices.retryOffered}>
        <Button
          look="outlined"
          size="sm"
          disabled={props.choices.busy}
          onClick={() => props.choices.onChoose("retry")}
          data-action="policy-retry"
        >
          {props.t("policy.hold.retry")}
        </Button>
      </Show>
      <Button
        look={props.held ? "filled" : "quiet"}
        size="sm"
        disabled={props.choices.busy}
        onClick={() => props.choices.onChoose("continue")}
        data-action="policy-continue"
      >
        {props.t("policy.hold.continue")}
      </Button>
    </div>
  )
}

function stopText(t: Translate, stop: PolicyStop) {
  const action = actionText(t, stop.action)
  return stop.reason === "policy_blocked" ? t("policy.block.stopped", { action }) : t("policy.block.limit", { action })
}

export function PolicyBlockNotice(props: { stop: PolicyStop; t: Translate; choices?: PolicyChoices }) {
  const offered = () => (props.stop.reason === "policy_blocked" ? props.choices : undefined)
  return (
    <div
      data-component="policy-block-notice"
      data-reason={props.stop.reason}
      role="status"
      class="px-4 md:px-6 w-full pt-3"
    >
      <Card class="gap-2.5 !py-2.5">
        <div class="flex items-start gap-2.5">
          <Icon name="shield-alert" size="sm" class="mt-0.5 shrink-0 text-warning" />
          <p data-slot="policy-block-text" class="type-body-sm text-foreground">
            {stopText(props.t, props.stop)}
          </p>
        </div>
        <Show when={offered()}>
          {(choices) => <PolicyChoiceButtons choices={choices()} held={false} t={props.t} />}
        </Show>
      </Card>
    </div>
  )
}

export function PolicyHoldCard(props: { hold: HoldView; t: Translate; choices: PolicyChoices }) {
  return (
    <div data-component="policy-hold" role="alert" class="mb-3">
      <Card tone="warning" class="gap-3 !px-4 !py-3">
        <div class="flex items-start gap-2.5">
          <Icon name="shield-alert" class="mt-0.5 shrink-0 text-warning" />
          <div class="grid gap-1">
            <h2 data-slot="policy-hold-title" class="type-label text-foreground">
              {props.t("policy.hold.title")}
            </h2>
            <p data-slot="policy-hold-text" class="type-body-sm text-muted-foreground">
              {props.t("policy.hold.body", { action: actionText(props.t, props.hold.action) })}
            </p>
          </div>
        </div>
        <PolicyChoiceButtons choices={props.choices} held t={props.t} />
      </Card>
    </div>
  )
}

export function ElevatedBanner(props: { execution: ExecutionStatus | undefined; t: Translate }) {
  return (
    <Show when={elevatedBanner(props.execution)}>
      {(banner) => (
        <div data-component="elevated-banner" data-tone={banner().tone} role="status" class="mb-3">
          <Card tone={banner().tone} class="!px-4 !py-3">
            <div class="flex items-start gap-2.5">
              <Icon
                name={banner().tone === "warning" ? "shield-alert" : "circle-info"}
                class={banner().tone === "warning" ? "mt-0.5 shrink-0 text-warning" : "mt-0.5 shrink-0 text-info"}
              />
              <div class="grid gap-1">
                <h2 data-slot="elevated-banner-title" class="type-label text-foreground">
                  {props.t("policy.elevated.title")}
                </h2>
                <p data-slot="elevated-banner-text" class="type-body-sm text-muted-foreground">
                  {props.t(banner().body)}
                </p>
              </div>
            </div>
          </Card>
        </div>
      )}
    </Show>
  )
}

export function UpdateRequiredCard(props: { t: Translate }) {
  return (
    <div data-component="update-required" role="alert" class="mb-3">
      <Card tone="warning" class="gap-1 !px-4 !py-3">
        <div class="flex items-start gap-2.5">
          <Icon name="circle-alert" class="mt-0.5 shrink-0 text-warning" />
          <div class="grid gap-1">
            <h2 data-slot="update-required-title" class="type-label text-foreground">
              {props.t("update.required.title")}
            </h2>
            <p data-slot="update-required-text" class="type-body-sm text-muted-foreground">
              {props.t("update.required.body")}
            </p>
          </div>
        </div>
      </Card>
    </div>
  )
}
