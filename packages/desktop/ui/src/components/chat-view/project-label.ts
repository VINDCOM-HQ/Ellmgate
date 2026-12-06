import { fileNameOf } from "@ellmgate-ai/util/file-path"

type ProjectLike = { name?: string; worktree: string; sandboxPaths?: string[] }

export const projectLabel = (directory: string, projects: readonly ProjectLike[]): string => {
  const owner = directory
    ? projects.find((item) => item.worktree === directory || item.sandboxPaths?.includes(directory))
    : undefined
  if (!owner) return fileNameOf(directory)
  return owner.name || fileNameOf(owner.worktree)
}
