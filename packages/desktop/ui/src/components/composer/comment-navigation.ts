import { createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { useReviewNotes } from "@/context/review/review-notes"
import { useFileStore } from "@/context/files/file-store"
import { useWorkbench } from "@/context/workbench/workbench"
import { useConversations } from "@/context/conversation/conversation-store"
import { orderedTabPaths } from "./composer-rules"

type CommentTarget = { path: string; commentID?: string; commentOrigin?: "review" | "file" }

export function createCommentNavigation() {
  const params = useParams()
  const chats = useConversations()
  const bench = useWorkbench()
  const files = useFileStore()
  const notes = useReviewNotes()

  const scopeKey = createMemo(() => `${params.dir}${params.id ? `/${params.id}` : ""}`)
  const tabs = createMemo(() => bench.tabs(scopeKey))
  const sessionView = createMemo(() => bench.view(scopeKey))

  const recentPaths = createMemo(() => orderedTabPaths(tabs().all(), tabs().active(), files.pathFromTab))

  const changedInSession = (path: string) => {
    const diffs = params.id ? chats.data.session_diff[params.id] : undefined
    return !!diffs?.some((diff) => diff.path === path)
  }

  const prefersReview = (target: CommentTarget) => {
    if (target.commentOrigin === "review") return true
    if (target.commentOrigin === "file") return false
    return changedInSession(target.path)
  }

  const revealPanel = (tab: "changes" | "all") => {
    const review = sessionView().reviewPanel
    if (!review.opened()) review.open()
    const tree = bench.fileTree
    tree.open()
    tree.setTab(tab)
  }

  const showFile = (path: string) => {
    revealPanel("all")
    tabs().open(files.tab(path))
    files.load(path)
  }

  const openComment = (target: CommentTarget) => {
    if (!target.commentID) return
    const marker = { file: target.path, id: target.commentID }
    notes.setActive(marker)
    if (prefersReview(target)) revealPanel("changes")
    else showFile(target.path)
    requestAnimationFrame(() => notes.setFocus(marker))
  }

  const isActive = (target: CommentTarget) => {
    const active = notes.active()
    return !!target.commentID && target.commentID === active?.id && target.path === active?.file
  }

  const discard = (target: CommentTarget) => {
    if (target.commentID) notes.remove(target.path, target.commentID)
  }

  return { recentPaths, openComment, isActive, discard }
}
