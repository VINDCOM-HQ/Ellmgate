import type { FileRuleId } from "../types"
import { bannedRust } from "./banned-rust"
import { bannedShell } from "./banned-shell"
import { bannedSvelte, bannedTs } from "./banned-ts"
import {
  commentsDockerfile,
  commentsPowershell,
  commentsRpmSpec,
  commentsRust,
  commentsShell,
  commentsSql,
  commentsSvelte,
  commentsToml,
  commentsTs,
  commentsYaml,
  suppressions,
} from "./comments"
import { brandHex, openSource, ownedDomains, privateDenylist } from "./content"
import { controlBytes } from "./control-bytes"
import { editionsRule } from "./editions"
import { fileLines, fileSize, forbiddenFiles } from "./files"
import { pii } from "./pii"
import { runtimeConfig } from "./runtime-config"
import type { FileRule } from "./rule"

export const FILE_RULES: Readonly<Record<FileRuleId, FileRule>> = {
  "comments-ts": commentsTs,
  "comments-svelte": commentsSvelte,
  "comments-rust": commentsRust,
  "comments-sql": commentsSql,
  "comments-yaml": commentsYaml,
  "comments-shell": commentsShell,
  "comments-powershell": commentsPowershell,
  "comments-toml": commentsToml,
  "comments-dockerfile": commentsDockerfile,
  "comments-rpm-spec": commentsRpmSpec,
  suppressions,
  "banned-ts": bannedTs,
  "banned-svelte": bannedSvelte,
  "banned-rust": bannedRust,
  "banned-shell": bannedShell,
  "runtime-config": runtimeConfig,
  "control-bytes": controlBytes,
  pii,
  "owned-domains": ownedDomains,
  "open-source": openSource,
  editions: editionsRule,
  "forbidden-files": forbiddenFiles,
  "file-size": fileSize,
  "file-lines": fileLines,
  "brand-hex": brandHex,
  "private-denylist": privateDenylist,
}
