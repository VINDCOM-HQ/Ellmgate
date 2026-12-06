import { describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { Toast as Kobalte } from "@kobalte/core/toast"
import { showToast, toaster } from "@ellmgate-ai/ui/feedback/toast"

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe("showToast onDismiss", () => {
  test("runs once the toast is removed", async () => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    const dispose = render(
      () => (
        <Kobalte.Region>
          <Kobalte.List />
        </Kobalte.Region>
      ),
      host,
    )
    const dismissed: number[] = []
    const id = showToast({ description: "notice", sticky: true, onDismiss: () => dismissed.push(id) })
    await settle()
    expect(host.textContent).toContain("notice")
    expect(dismissed).toEqual([])
    toaster.dismiss(id)
    await settle()
    expect(dismissed).toEqual([id])
    dispose()
    host.remove()
  })
})
