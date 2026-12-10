import { requireRole, validateCsrf, type AuthContext } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { mailLimits } from "#lib/server/email/mail-limits.ts"
import { sendMail } from "#lib/server/email/mail-sender.ts"
import {
  MAIL_NO_STORE,
  MAIL_TEST_SUBJECT,
  MAIL_TEST_TEXT,
  MailTestRequest,
  mailOutcomeName,
  mailRateLimited,
  mailSendRefusal,
  mailTestRecipient,
} from "#lib/server/email/mail-settings-http.ts"
import type { RequestHandler } from "./$types"

async function auditTestSend(auth: AuthContext, request: Request, status: number, outcome: string): Promise<void> {
  await recordConsoleChange(auth, request, status, {
    resource: "email_settings",
    resourceId: auth.tenantId,
    action: "email_settings.test_sent",
    fields: [],
    details: { recipientCount: 1, outcome },
  })
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    if (auth.session) validateCsrf(request, auth.session)
    await parseBody(request, MailTestRequest)
    const recipient = mailTestRecipient(auth.email)
    const limit = await (await mailLimits()).consumeTest(auth.tenantId, auth.userId)
    if (!limit.allowed) {
      await auditTestSend(auth, request, 429, "rate_limited")
      throw mailRateLimited(limit.retryAfterSeconds)
    }
    const outcome = await sendMail(auth.tenantId, "test", {
      to: [recipient],
      subject: MAIL_TEST_SUBJECT,
      text: MAIL_TEST_TEXT,
    })
    if (outcome.status !== "sent") {
      const refusal = mailSendRefusal(outcome)
      await auditTestSend(auth, request, refusal.status, mailOutcomeName(outcome))
      throw refusal
    }
    await auditTestSend(auth, request, 200, "sent")
    return Response.json({ data: { outcome: "sent", recipients: 1 } }, { headers: MAIL_NO_STORE })
  } catch (e) {
    return handleError(e)
  }
}
