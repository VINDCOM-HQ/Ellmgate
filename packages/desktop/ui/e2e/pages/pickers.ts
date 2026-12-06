import { expect, type Locator, type Page } from "@playwright/test"
import { dom, pickerRowWithKey, pickerRowWithKeyPrefix } from "../support/dom-hooks"

export type PickerTarget =
  | { readonly key: string }
  | { readonly keyPrefix: string }
  | { readonly text: string | RegExp }

function rowFor(scope: Locator | Page, target: PickerTarget): Locator {
  if ("key" in target) return scope.locator(pickerRowWithKey(target.key)).first()
  if ("keyPrefix" in target) return scope.locator(pickerRowWithKeyPrefix(target.keyPrefix)).first()
  return scope.locator(dom.pickerRow).filter({ hasText: target.text }).first()
}

export async function choosePickerRow(scope: Locator | Page, target: PickerTarget): Promise<Locator> {
  const row = rowFor(scope, target)
  await expect(row).toBeVisible()
  await row.click()
  return row
}
