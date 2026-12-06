import { redirect } from "@sveltejs/kit"
import { firstRunSetupOpen } from "#lib/server/first-run-setup.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async () => {
  if (!(await firstRunSetupOpen())) {
    throw redirect(302, "/login")
  }
  return {}
}
