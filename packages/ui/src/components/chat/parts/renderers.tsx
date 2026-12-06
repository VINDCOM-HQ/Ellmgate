import type { MessageBlock, SessionMessage, ToolMetadata } from "@ellmgate-ai/sdk"
import type { Component } from "solid-js"
import type { ToolDisclosure } from "../tool-card"

type Fields = Record<string, unknown>

export type MessageViewProps = { message: SessionMessage; blocks: MessageBlock[] }

export type BlockViewProps = Pick<ToolDisclosure, "summaryOnly" | "startOpen"> & {
  block: MessageBlock
  message: SessionMessage
}

export type ToolViewProps = ToolDisclosure & {
  name: string
  input: Fields
  metadata?: ToolMetadata
  output?: string
  status?: string
}

export type BlockRenderer = Component<BlockViewProps>
export type ToolRenderer = Component<ToolViewProps>

const blockRenderers = new Map<string, BlockRenderer>()
const toolRenderers = new Map<string, ToolRenderer>()

export function defineBlockView(type: MessageBlock["type"], renderer: BlockRenderer): void {
  blockRenderers.set(type, renderer)
}

export function blockViewFor(type: string): BlockRenderer | undefined {
  return blockRenderers.get(type)
}

export function defineToolView(name: string, renderer: ToolRenderer): void {
  toolRenderers.set(name, renderer)
}

export function toolViewFor(name: string): ToolRenderer | undefined {
  return toolRenderers.get(name)
}
