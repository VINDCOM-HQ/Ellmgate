import { createEffect, createMemo, Show, type Accessor, type ParentProps } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { SessionDataProvider, type ApprovalReply, type QuestionAnswerSet } from "@ellmgate-ai/ui/providers/session-data"
import { useModalStack } from "@ellmgate-ai/ui/providers/modal-stack"
import { showToast } from "@ellmgate-ai/ui/feedback/toast"
import { DirectoryClientProvider, useDirectoryClient } from "@/context/engine/directory-client"
import { ConversationsProvider, useConversations } from "@/context/conversation/conversation-store"
import { TurnSetupProvider } from "@/context/turn-setup/turn-setup"
import { ModelNoticeCenterProvider } from "@/context/model-notice-center"
import { useHost } from "@/context/host/host-bridge"
import { useLocale } from "@/context/locale/locale"
import { ModelChooserDialog } from "@/components/model-picker/model-chooser"
import { tryDecodeBase64 } from "@/utils/safe-base64"

type DirectoryScope = { directory: Accessor<string>; encoded: () => string | undefined }

const describeFailure = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure))

function useFileOpener(directory: Accessor<string>) {
  const host = useHost()
  const { t } = useLocale()
  if (!host.openPath) return undefined
  return (path: string) => {
    void host
      .openPath?.(path, directory())
      ?.catch((failure: unknown) =>
        showToast({ title: t("compose.fail.openFile"), description: describeFailure(failure) }),
      )
  }
}

function useRequestReplies() {
  const workspace = useDirectoryClient()
  return {
    permission: (reply: ApprovalReply) =>
      void workspace.client.decideApproval({
        approvalId: reply.approvalId,
        approvalDecision: { decision: reply.decision, message: reply.message },
      }),
    answer: (input: QuestionAnswerSet) =>
      void workspace.client.answerQuestion({
        questionId: input.questionId,
        questionResponse: { answers: input.answers },
      }),
    dismiss: (input: Pick<QuestionAnswerSet, "questionId">) =>
      void workspace.client.dismissQuestion({ questionId: input.questionId }),
  }
}

function DirectoryData(props: ParentProps<DirectoryScope>) {
  const synced = useConversations()
  const go = useNavigate()
  const dialogs = useModalStack()
  const replies = useRequestReplies()
  const openFile = useFileOpener(props.directory)

  return (
    <SessionDataProvider
      store={synced.data}
      directory={props.directory()}
      onApprovalReply={replies.permission}
      onQuestionAnswer={replies.answer}
      onQuestionDismiss={replies.dismiss}
      onOpenSession={(sessionId: string) => go(`/${props.encoded()}/session/${sessionId}`)}
      onOpenFile={openFile}
    >
      <TurnSetupProvider>
        <ModelNoticeCenterProvider openModelPicker={() => dialogs.open(() => <ModelChooserDialog />)}>
          {props.children}
        </ModelNoticeCenterProvider>
      </TurnSetupProvider>
    </SessionDataProvider>
  )
}

function useInvalidDirectoryRedirect(encoded: () => string | undefined, decoded: Accessor<string>) {
  const go = useNavigate()
  const { t } = useLocale()
  createEffect(() => {
    if (!encoded() || decoded()) return
    showToast({ tone: "error", title: t("shared.state.requestFailed"), description: t("projects.badPath") })
    go("/")
  })
}

export default function DirectoryLayout(props: ParentProps) {
  const route = useParams()
  const encoded = () => route.dir
  const decoded = createMemo(() => tryDecodeBase64(route.dir) ?? "")
  useInvalidDirectoryRedirect(encoded, decoded)

  return (
    <Show when={decoded() !== ""}>
      <DirectoryClientProvider directory={decoded}>
        <ConversationsProvider>
          <DirectoryData directory={decoded} encoded={encoded}>
            {props.children}
          </DirectoryData>
        </ConversationsProvider>
      </DirectoryClientProvider>
    </Show>
  )
}
