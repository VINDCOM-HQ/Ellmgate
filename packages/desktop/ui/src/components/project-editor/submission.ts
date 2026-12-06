export type ProjectDraft = { name: string; color: string; iconUrl: string; startup: string }

type DraftSource = {
  name?: string
  icon?: { color?: string; override?: string }
  commands?: { start?: string }
}

export function draftFromProject(project: DraftSource, folderName: string): ProjectDraft {
  return {
    name: project.name || folderName,
    color: project.icon?.color || "pink",
    iconUrl: project.icon?.override || "",
    startup: project.commands?.start ?? "",
  }
}

export type ProjectSave =
  | {
      target: "server"
      workspaceId: string
      name: string
      icon: { color: string; override: string }
      commands: { start: string }
      localIcon: string | undefined
    }
  | {
      target: "local"
      name: string
      icon: { color: string; override: string | undefined }
      commands: { start: string | undefined }
    }

export function planProjectSave(project: { id?: string }, folderName: string, draft: ProjectDraft): ProjectSave {
  const typed = draft.name.trim()
  const name = typed === folderName ? "" : typed
  const start = draft.startup.trim()
  if (project.id && project.id !== "global") {
    return {
      target: "server",
      workspaceId: project.id,
      name,
      icon: { color: draft.color, override: draft.iconUrl },
      commands: { start },
      localIcon: draft.iconUrl || undefined,
    }
  }
  return {
    target: "local",
    name,
    icon: { color: draft.color, override: draft.iconUrl || undefined },
    commands: { start: start || undefined },
  }
}

export const isImageFile = (file: Pick<File, "type">) => file.type.startsWith("image/")

export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the selected image"))
    reader.readAsDataURL(file)
  })
}
