import type { IconName } from "../display/icon-set"

export type FileGlyph = Extract<IconName, `file${string}` | "folder" | "folder-open">

const byExtension = {
  file: [],
  "file-archive": ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "zst"],
  "file-audio": ["mp3", "wav", "ogg", "flac", "m4a", "aac"],
  "file-code": [
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "rs",
    "go",
    "py",
    "rb",
    "java",
    "kt",
    "swift",
    "c",
    "h",
    "cc",
    "cpp",
    "hpp",
    "cs",
    "php",
    "svelte",
    "vue",
    "html",
    "css",
    "scss",
    "sql",
    "zig",
    "lua",
    "dart",
    "ex",
    "exs",
  ],
  "file-config": ["toml", "ini", "cfg", "conf", "env", "properties", "editorconfig"],
  "file-data": ["json", "jsonc", "json5", "yaml", "yml", "xml", "graphql", "proto"],
  "file-diff": ["diff", "patch"],
  "file-font": ["ttf", "otf", "woff", "woff2"],
  "file-image": ["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"],
  "file-key": ["pem", "key", "crt", "cer", "pub"],
  "file-lock": ["lock", "lockb"],
  "file-script": ["sh", "bash", "zsh", "fish", "ps1", "bat", "cmd"],
  "file-sheet": ["csv", "tsv", "xlsx", "xls", "ods"],
  "file-text": ["md", "mdx", "txt", "rst", "adoc", "pdf", "doc", "docx"],
  "file-video": ["mp4", "mov", "webm", "mkv", "avi"],
  folder: [],
  "folder-open": [],
} satisfies Record<FileGlyph, readonly string[]>

const byName: Readonly<Record<string, FileGlyph>> = {
  dockerfile: "file-config",
  makefile: "file-script",
  license: "file-text",
  "package-lock.json": "file-lock",
  "pnpm-lock.yaml": "file-lock",
  "yarn.lock": "file-lock",
  "bun.lock": "file-lock",
  "cargo.lock": "file-lock",
  ".gitignore": "file-config",
  ".env": "file-config",
}

const glyphNames = Object.keys(byExtension).filter((key): key is FileGlyph => key in byExtension)

const glyphForExtension = new Map<string, FileGlyph>(
  glyphNames.flatMap((glyph) => byExtension[glyph].map((extension): [string, FileGlyph] => [extension, glyph])),
)

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0)
  return (parts[parts.length - 1] ?? "").toLowerCase()
}

export function fileGlyph(path: string, kind: "file" | "directory", expanded = false): FileGlyph {
  if (kind === "directory") return expanded ? "folder-open" : "folder"
  const name = baseName(path)
  const named = byName[name]
  if (named) return named
  const dot = name.lastIndexOf(".")
  if (dot < 0) return "file"
  return glyphForExtension.get(name.slice(dot + 1)) ?? "file"
}
