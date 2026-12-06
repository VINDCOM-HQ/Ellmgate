import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.policy.load(pageEvent))

export const actions: Actions = {
  provisionSubject: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.provisionSubject),
  departmentMembership: (event) =>
    runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.departmentMembership),
  departmentContribution: (event) =>
    runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.departmentContribution),
  crossDepartmentRead: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.crossDepartmentRead),
  createDepartment: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.createDepartment),
  createScope: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.createScope),
  scopeMembership: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.scopeMembership),
  scopeContribution: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.scopeContribution),
  governanceCapability: (event) =>
    runWikiAction(event, (hiveMind) => hiveMind.wiki.policy.actions.governanceCapability),
}
