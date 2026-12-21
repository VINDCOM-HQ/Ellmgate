import * as assert from "assert"
import { randomUUID } from "crypto"
import * as os from "os"
import * as path from "path"
import * as vscode from "vscode"
import {
  ATTACHMENT_LIMITS,
  MODEL_ATTACHMENT_MESSAGE,
  TOO_LARGE_MESSAGE,
  TYPE_MESSAGE,
  UNREADABLE_MESSAGE,
  type AttachmentResult,
} from "../panel/attachment-rules"
import {
  currentFileAttachment,
  droppedAttachments,
  readAttachmentUri,
  selectionAttachment,
} from "../panel/attachment-source"

const EXTENSION_ID = "vindcom.ellmgate"

function scratchFolder(): vscode.Uri {
  return vscode.Uri.file(path.join(os.tmpdir(), `ellmgate-attachments-${randomUUID()}`))
}

function refusal(result: AttachmentResult | undefined): string | undefined {
  return result && !result.ok ? result.message : undefined
}

function accepted(result: AttachmentResult | undefined) {
  assert.ok(result?.ok, `the attachment is accepted: ${refusal(result) ?? "no result"}`)
  return result.attachment
}

suite("Ellmgate attachments in the editor host", () => {
  const folder = scratchFolder()
  const file = (name: string) => vscode.Uri.joinPath(folder, name)

  suiteSetup(async () => {
    await vscode.workspace.fs.createDirectory(folder)
  })

  suiteTeardown(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors")
    await vscode.workspace.fs.delete(folder, { recursive: true, useTrash: false })
  })

  test("reads a text file from disk as a text attachment", async () => {
    const uri = file("notes.md")
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode("# Notes\n"))
    const attachment = accepted(await readAttachmentUri(uri))
    assert.strictEqual(attachment.fileName, "notes.md")
    assert.strictEqual(attachment.mediaType, "text/markdown")
    assert.strictEqual(attachment.size, 8)
    assert.ok(attachment.dataUrl.startsWith("data:text/markdown;base64,"))
  })

  test("reads an image from disk with its image media type", async () => {
    const uri = file("pixel.png")
    await vscode.workspace.fs.writeFile(uri, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const attachment = accepted(await readAttachmentUri(uri))
    assert.strictEqual(attachment.mediaType, "image/png")
  })

  test("a text-only model rejects an image dropped from the editor", async () => {
    const uri = file("blocked.png")
    const results = await droppedAttachments([uri.toString()], { image: false, pdf: false })
    assert.deepStrictEqual(results.map(refusal), [MODEL_ATTACHMENT_MESSAGE])
  })

  test("refuses a folder as unreadable", async () => {
    const uri = file("nested")
    await vscode.workspace.fs.createDirectory(uri)
    assert.strictEqual(refusal(await readAttachmentUri(uri)), UNREADABLE_MESSAGE)
  })

  test("refuses a missing file as unreadable", async () => {
    assert.strictEqual(refusal(await readAttachmentUri(file("missing.txt"))), UNREADABLE_MESSAGE)
  })

  test("refuses a file over the per-file limit before reading it", async () => {
    const uri = file("large.txt")
    await vscode.workspace.fs.writeFile(uri, new Uint8Array(ATTACHMENT_LIMITS.fileBytes + 1).fill(0x61))
    assert.strictEqual(refusal(await readAttachmentUri(uri)), TOO_LARGE_MESSAGE)
  })

  test("refuses a binary file the model cannot take", async () => {
    const uri = file("tool.exe")
    await vscode.workspace.fs.writeFile(uri, new Uint8Array([0x4d, 0x5a, 0x00, 0xff]))
    assert.strictEqual(refusal(await readAttachmentUri(uri)), TYPE_MESSAGE)
  })

  test("reads dropped file URIs and ignores dropped links to other schemes", async () => {
    const uri = file("dropped.json")
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode('{"ok":true}'))
    const results = await droppedAttachments([uri.toString(), "https://example.com/page.html"])
    assert.strictEqual(results.length, 1)
    assert.strictEqual(accepted(results[0]).mediaType, "application/json")
  })

  test("refuses a drop that carries no file", async () => {
    const results = await droppedAttachments(["https://example.com/page.html", "not a uri"])
    assert.deepStrictEqual(results.map(refusal), [UNREADABLE_MESSAGE])
  })

  test("takes the open editor and its selection as attachments", async () => {
    const uri = file("source.ts")
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode("const a = 1\nconst b = 2\nconst c = 3\n"))
    const editor = await vscode.window.showTextDocument(uri)
    const whole = accepted(currentFileAttachment())
    assert.strictEqual(whole.fileName, "source.ts")
    assert.strictEqual(whole.size, 36)
    editor.selection = new vscode.Selection(0, 0, 1, 11)
    const selected = accepted(selectionAttachment())
    assert.strictEqual(selected.fileName, "source-lines-1-2.ts")
    assert.strictEqual(selected.size, 23)
    editor.selection = new vscode.Selection(0, 0, 0, 0)
    assert.strictEqual(selectionAttachment(), undefined, "an empty selection attaches nothing")
  })

  test("runs the attach commands from the editor without breaking the extension", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    await ext?.activate()
    const commands = await vscode.commands.getCommands(true)
    for (const command of ["ellmgate.attachCurrentFile", "ellmgate.attachSelection"]) {
      assert.ok(commands.includes(command), `${command} is registered`)
    }
    const uri = file("attach-commands.ts")
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode("const a = 1\n"))
    const editor = await vscode.window.showTextDocument(uri)
    editor.selection = new vscode.Selection(0, 0, 0, 11)
    await vscode.commands.executeCommand("ellmgate.attachCurrentFile")
    await vscode.window.showTextDocument(editor.document)
    await vscode.commands.executeCommand("ellmgate.attachSelection")
    assert.strictEqual(ext?.isActive, true, "attaching from the editor must not stop someone writing code")
  })

  test("runs the attach commands with no editor open as a no-op", async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors")
    assert.strictEqual(currentFileAttachment(), undefined)
    await vscode.commands.executeCommand("ellmgate.attachCurrentFile")
    await vscode.commands.executeCommand("ellmgate.attachSelection")
    assert.strictEqual(vscode.extensions.getExtension(EXTENSION_ID)?.isActive, true)
  })
})
