import { handleError } from "#lib/server/api-utils.ts"
import {
  HIVEMIND_JOB_NO_STORE,
  HIVEMIND_JOB_STREAM_HEADERS,
  hiveMindJobCaller,
  hiveMindJobFailure,
  hiveMindJobId,
  hiveMindJobStream,
  wantsEventStream,
} from "#lib/server/hivemind-jobs.ts"
import type { RequestHandler } from "./$types"

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const jobs = await hiveMindJobCaller(request)
    const jobId = hiveMindJobId(params)
    const current = await jobs.get(jobId)
    if (!current.ok) throw hiveMindJobFailure(current)
    if (wantsEventStream(request)) {
      return new Response(hiveMindJobStream(jobs, jobId, request.signal), { headers: HIVEMIND_JOB_STREAM_HEADERS })
    }
    return Response.json({ data: current.data }, { headers: HIVEMIND_JOB_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
