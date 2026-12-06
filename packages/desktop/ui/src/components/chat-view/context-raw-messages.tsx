import { createMemo, For } from "solid-js"
import { contentHash } from "@ellmgate-ai/util/content-hash"
import { Icon } from "@ellmgate-ai/ui/display/icon"
import { Fold } from "@ellmgate-ai/ui/layout/fold"
import { FoldStickyHead } from "@ellmgate-ai/ui/layout/fold-sticky-head"
import { Code } from "@ellmgate-ai/ui/files/code"
import type { MessageBlock, SessionMessage, Timestamp } from "@ellmgate-ai/sdk"

type RawMessagesProps = {
  messages: readonly SessionMessage[]
  blocksOf: (messageId: string) => readonly MessageBlock[]
  when: (stamp: Timestamp | undefined) => string
  onRendered: () => void
}

export const rawMessageDocument = (message: SessionMessage, blocks: readonly MessageBlock[]) => {
  const contents = JSON.stringify({ message, blocks }, null, 2)
  return { name: `${message.role}-${message.id}.json`, contents, cacheKey: contentHash(contents) }
}

function RawMessageEntry(props: { message: SessionMessage } & Omit<RawMessagesProps, "messages">) {
  const payload = createMemo(() => rawMessageDocument(props.message, props.blocksOf(props.message.id)))

  return (
    <Fold.Item value={props.message.id}>
      <FoldStickyHead>
        <Fold.Trigger>
          <span class="flex w-full items-center justify-between gap-2">
            <span class="min-w-0 truncate">
              {props.message.role} <span class="text-foreground">• {props.message.id}</span>
            </span>
            <span class="flex shrink-0 items-center gap-3 type-body-sm text-muted-foreground">
              {props.when(props.message.createdAt)}
              <Icon name="chevron-grabber-vertical" size="sm" />
            </span>
          </span>
        </Fold.Trigger>
      </FoldStickyHead>
      <Fold.Content class="bg-background">
        <div class="p-3">
          <Code file={payload()} overflow="wrap" class="select-text" onRendered={props.onRendered} />
        </div>
      </Fold.Content>
    </Fold.Item>
  )
}

export function ContextRawMessages(props: RawMessagesProps) {
  return (
    <Fold multiple>
      <For each={props.messages}>
        {(message) => (
          <RawMessageEntry
            message={message}
            blocksOf={props.blocksOf}
            when={props.when}
            onRendered={props.onRendered}
          />
        )}
      </For>
    </Fold>
  )
}
