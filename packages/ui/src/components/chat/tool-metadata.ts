import type { ToolMetadata } from "@ellmgate-ai/sdk"

export type ToolMetadataKind = ToolMetadata["kind"]

export type MetadataOf<K extends ToolMetadataKind> = Extract<ToolMetadata, { kind: K }>

function isKind<K extends ToolMetadataKind>(metadata: ToolMetadata, kind: K): metadata is MetadataOf<K> {
  return metadata.kind === kind
}

export function metadataOf<K extends ToolMetadataKind>(
  metadata: ToolMetadata | undefined,
  kind: K,
): MetadataOf<K> | undefined {
  return metadata && isKind(metadata, kind) ? metadata : undefined
}
