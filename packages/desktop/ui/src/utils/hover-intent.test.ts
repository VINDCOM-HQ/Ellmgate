import { describe, expect, test } from "bun:test"
import { createHoverIntent } from "./hover-intent"

const menuElement = () => {
  const element = document.createElement("div")
  element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 200)
  return element
}

const pointer = (x: number, y: number) => new MouseEvent("mousemove", { clientX: x, clientY: y })

const setup = (initial?: string) => {
  const activated: string[] = []
  const state = { active: initial }
  const element = menuElement()
  const aim = createHoverIntent({
    enabled: () => true,
    active: () => state.active,
    el: () => element,
    onActivate: (id) => {
      activated.push(id)
      state.active = id
    },
    delay: 20,
  })
  return { aim, activated }
}

describe("createHoverIntent", () => {
  test("activates immediately when nothing is active", () => {
    const { aim, activated } = setup()
    aim.enter("a", pointer(10, 10))
    expect(activated).toEqual(["a"])
  })

  test("activates immediately when the pointer is not aiming at the submenu", () => {
    const { aim, activated } = setup("a")
    aim.move(pointer(40, 50))
    aim.enter("b", pointer(40, 150))
    expect(activated).toEqual(["b"])
  })

  test("defers activation while aiming and fires if still hovered", async () => {
    const { aim, activated } = setup("a")
    aim.move(pointer(10, 100))
    aim.enter("b", pointer(40, 100))
    expect(activated).toEqual([])
    await Bun.sleep(40)
    expect(activated).toEqual(["b"])
  })

  test("drops a deferred activation when the item is left", async () => {
    const { aim, activated } = setup("a")
    aim.move(pointer(10, 100))
    aim.enter("b", pointer(40, 100))
    aim.leave("b")
    await Bun.sleep(40)
    expect(activated).toEqual([])
  })

  test("reset cancels pending work", async () => {
    const { aim, activated } = setup("a")
    aim.move(pointer(10, 100))
    aim.enter("b", pointer(40, 100))
    aim.reset()
    await Bun.sleep(40)
    expect(activated).toEqual([])
  })
})
