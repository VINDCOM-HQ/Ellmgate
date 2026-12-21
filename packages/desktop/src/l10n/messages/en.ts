export const messages = {
  "desktop.menubar.app.reloadInterface": "Reload Interface",
  "desktop.menubar.app.restart": "Restart Ellmgate",

  "desktop.dialog.chooseFolder": "Pick a folder",
  "desktop.dialog.chooseFile": "Pick a file",
  "desktop.dialog.chooseSaveLocation": "Choose where to save",

  "desktop.menubar.file.title": "File",
  "desktop.menubar.file.startSession": "Start a Session",
  "desktop.menubar.file.openProject": "Open a Project…",
  "desktop.menubar.file.browseShared": "Browse Shared Sessions…",

  "desktop.menubar.edit.title": "Edit",

  "desktop.menubar.view.title": "View",
  "desktop.menubar.view.sidebar": "Show/Hide Sidebar",
  "desktop.menubar.view.filePanel": "Show/Hide File Panel",
  "desktop.menubar.view.goBack": "Go Back",
  "desktop.menubar.view.goForward": "Go Forward",
  "desktop.menubar.view.sessionAbove": "Select Session Above",
  "desktop.menubar.view.sessionBelow": "Select Session Below",

  "desktop.menubar.help.title": "Help",
  "desktop.menubar.help.userGuide": "Ellmgate User Guide",
  "desktop.menubar.help.discussions": "Community Discussions",
  "desktop.menubar.help.suggest": "Suggest an Improvement",
  "desktop.menubar.help.reportProblem": "Report a Problem",

  "desktop.openPath.confirm.title": "Open file?",
  "desktop.openPath.confirm.message":
    "Open {{file}} with its default app? Only open files you trust: some files run programs when opened.",
  "desktop.openPath.outsideWorkspace": "Only files inside the current workspace can be opened.",

  "desktop.enrollment.title": "Device enrolment",
  "desktop.enrollment.description":
    "This device is managed by your organisation's admin console. Only your IT administrator can enrol or unenrol it.",
  "desktop.enrollment.adminRequired":
    "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
  "desktop.enrollment.managedByIt": "Only your IT administrator can change or remove this device's enrolment.",
  "desktop.enrollment.loading": "Checking enrolment…",
  "desktop.enrollment.state.unenrolled": "Not enrolled",
  "desktop.enrollment.state.enrolled": "Enrolled",
  "desktop.enrollment.state.mismatch": "Enrolled to a different deployment",
  "desktop.enrollment.state.revoked": "Revoked",
  "desktop.enrollment.state.pending": "Waiting for confirmation",
  "desktop.enrollment.field.state": "Status",
  "desktop.enrollment.field.console": "Admin console",
  "desktop.enrollment.field.fingerprint": "Deployment fingerprint",
  "desktop.enrollment.field.source": "Enrolled by",
  "desktop.enrollment.field.enrolledAt": "Enrolled at",
  "desktop.enrollment.field.deviceKey": "Device key",
  "desktop.enrollment.userKey.machineAttested": "Machine-attested",
  "desktop.enrollment.userKey.asserted": "Asserted (not proof of an enrolled device)",
  "desktop.enrollment.userKey.none": "Not registered yet",
  "desktop.enrollment.userKey.blocked": "Access to this device was removed",
  "desktop.enrollment.userKey.capReached": "This device has reached its user limit",
  "desktop.enrollment.userKey.attested": "Attested {{minutes}} min ago",
  "desktop.enrollment.source.user": "You",
  "desktop.enrollment.source.mdm": "Your organisation (managed)",
  "desktop.enrollment.mismatch.help":
    "This device trusts a different deployment than the one it is enrolled to. Ask IT whether to re-enrol.",
  "desktop.enrollment.revoked.help":
    "Your organisation revoked this device's enrolment. Ask IT for a new enrolment link.",
  "desktop.enrollment.firstRun.title": "Enrol this device",
  "desktop.enrollment.firstRun.body":
    "Ellmgate is not connected to an admin console yet. Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
  "desktop.enrollment.error.invalid_request": "The enrolment request is not valid.",
  "desktop.enrollment.error.invalid_token": "The enrolment token or link is not valid. Ask IT for a new one.",
  "desktop.enrollment.error.insecure_console": "The admin console address must use HTTPS.",
  "desktop.enrollment.error.console_mismatch": "This device is managed by a different admin console.",
  "desktop.enrollment.error.console_misconfigured": "The admin console configured on this device is not valid. Ask IT.",
  "desktop.enrollment.error.user_enrollment_disabled": "Your organisation does not allow users to enrol this device.",
  "desktop.enrollment.error.unenroll_forbidden":
    "Unenrolling this device needs administrator rights. Ask your IT administrator.",
  "desktop.enrollment.error.elevation_required":
    "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
  "desktop.enrollment.error.no_pending_enrollment": "The enrolment expired or was replaced. Start again.",
  "desktop.enrollment.error.fingerprint_mismatch": "The deployment fingerprint did not match. Nothing was saved.",
  "desktop.enrollment.error.enrollment_refused": "The admin console refused the enrolment token. Ask IT for a new one.",
  "desktop.enrollment.error.enrollment_unverified":
    "The admin console response could not be verified. Nothing was saved.",
  "desktop.enrollment.error.policy_mismatch": "The admin console does not match this device's enrolment policy.",
  "desktop.enrollment.error.console_unavailable": "The admin console could not be reached or is busy. Try again later.",
  "desktop.enrollment.error.storage_unavailable": "Protected local storage is unavailable.",
  "desktop.enrollment.error.internal_error": "The enrolment could not be completed.",
  "desktop.enrollment.error.local_transport_required":
    "The Ellmgate engine refused the request because the connection is not trusted.",
  "desktop.enrollment.error.origin_forbidden":
    "The Ellmgate engine refused the request because the connection is not trusted.",
  "desktop.enrollment.error.unsupported_media_type": "The enrolment request is not valid.",
  "desktop.enrollment.error.payload_too_large": "The enrolment request is too large.",
  "desktop.enrollment.error.engine_unreachable": "The Ellmgate engine is not running. Restart Ellmgate and try again.",
  "desktop.enrollment.error.declined": "Enrolment cancelled. Nothing was saved.",
  "desktop.enrollment.error.unauthorized":
    "The Ellmgate engine did not accept this app. Restart Ellmgate and try again.",
  "desktop.enrollment.error.client_api_unsupported":
    "This Ellmgate app is older than the Ellmgate engine on this device. Update Ellmgate.",
  "desktop.enrollment.error.engine_update_required": "Update Ellmgate on this device.",
  "desktop.enrollment.error.unexpected_reply":
    "The Ellmgate engine gave an unexpected answer. Update Ellmgate and try again.",
  "desktop.provision.error.license_not_activated":
    "This deployment is not activated. An administrator must activate a licence in the Admin Console.",
  "desktop.provision.error.license_expired":
    "This deployment's licence has expired. An administrator must renew it in the Admin Console.",
  "desktop.provision.error.license_suspended": "This deployment's licence is suspended. Contact your administrator.",
  "desktop.provision.error.license_revoked": "This deployment's licence was revoked. Contact your administrator.",
  "desktop.provision.error.no_models":
    "No AI providers or models are configured. An administrator must configure at least one model in the Admin Console.",
  "desktop.provision.error.revoked":
    "Your organisation revoked this device's enrolment. Ask IT for a new enrolment link, then enrol again in Settings.",
  "desktop.provision.error.unreachable":
    "The admin console could not be reached and no cached configuration exists on this device. Check the network, then restart Ellmgate.",
  "desktop.provision.error.unauthenticated": "Sign-in was not accepted by the Ellmgate engine. Sign in again.",
  "desktop.provision.error.update_required":
    "This Ellmgate app and the Ellmgate engine on this device do not match. Update Ellmgate.",
  "desktop.provision.error.enrolled_device_required":
    "This organisation requires an enrolled device. Ask IT to enrol this device.",
  "desktop.provision.error.revoked_at":
    "Your organisation revoked this device's enrolment with {{host}}. Ask IT for a new enrolment link, then enrol again in Settings.",
  "desktop.provision.error.other_deployment":
    "This device is enrolled with a different Ellmgate deployment. Ask your IT administrator to re-enrol it for this organisation.",
  "desktop.provision.error.other_deployment_at":
    "This device is enrolled with a different Ellmgate deployment ({{host}}). Ask your IT administrator to re-enrol it for this organisation.",
  "desktop.provision.error.device_not_recognised":
    "Your organisation's admin console does not recognise this device's enrolment. The device may have been unenrolled, or the console was replaced by a different deployment. Ask your IT administrator to re-enrol it for this organisation.",
  "desktop.provision.error.device_not_recognised_at":
    "The admin console at {{host}} does not recognise this device's enrolment. The device may have been unenrolled, or the console was replaced by a different deployment. Ask your IT administrator to re-enrol it for this organisation.",
  "desktop.provision.error.config_unverified":
    "This device could not verify your organisation's configuration. If the admin console was replaced or reinstalled, this device is still enrolled with the old one. Ask your IT administrator to re-enrol it for this organisation.",
  "desktop.provision.error.config_unverified_at":
    "This device could not verify your organisation's configuration from {{host}}. If that admin console was replaced or reinstalled, this device is still enrolled with the old one. Ask your IT administrator to re-enrol it for this organisation.",
  "desktop.provision.error.generic":
    "Ellmgate could not apply your organisation's configuration. Restart Ellmgate, and contact IT if it persists.",
  "desktop.provision.warning.cached":
    "Admin console unreachable. Using the cached configuration; the agent may not have the latest settings.",
  "desktop.settings.enrollment.tab": "Device",
  "desktop.enrollment.notice.dismiss": "Dismiss",
  "desktop.signIn.password.title": "Sign in to Ellmgate",
  "desktop.signIn.password.email": "Email",
  "desktop.signIn.password.password": "Password",
  "desktop.signIn.password.submit": "Sign in",
  "desktop.signIn.password.submitting": "Signing in…",
  "desktop.signIn.password.missing": "Enter your email and password.",
  "desktop.signIn.change.title": "Choose a new password",
  "desktop.signIn.change.body":
    "Your administrator gave you a temporary password. Choose your own to finish signing in.",
  "desktop.signIn.change.newPassword": "New password",
  "desktop.signIn.change.confirmPassword": "Confirm new password",
  "desktop.signIn.change.submit": "Set password and sign in",
  "desktop.signIn.change.mismatch": "The two passwords do not match.",
  "desktop.signIn.change.missing": "Enter a new password.",
  "desktop.signIn.password.subtitle": "Use your Ellmgate account to continue.",
  "desktop.signIn.password.emailPlaceholder": "name@example.com",
  "desktop.signIn.password.show": "Show password",
  "desktop.signIn.password.hide": "Hide password",
  "desktop.signIn.capsLock": "Caps Lock is on",
  "desktop.signIn.checking": "Checking your sign-in…",
  "desktop.signIn.sso.title": "Continue in your browser",
  "desktop.signIn.sso.body":
    "Your organisation's sign-in page is open in your browser. Finish signing in there and Ellmgate continues on its own.",
  "desktop.signIn.sso.waiting": "Waiting for your browser…",
  "desktop.signIn.syncing": "Applying your organisation's settings…",
  "desktop.signIn.error.title": "Sign-in did not complete",
  "desktop.signIn.error.retry": "Try again",
  "desktop.signIn.version": "Version {{version}}",
  "desktop.reauth.title": "Your session has ended",
  "desktop.reauth.body":
    "For your security, sign in again to keep working. Your conversations and drafts stay as they are.",
  "desktop.reauth.sso.action": "Sign in with your organisation",
  "desktop.reauth.sso.hint": "Your organisation's sign-in page opens in your browser.",
  "desktop.reauth.signOut": "Sign out",
  "desktop.reauth.restored": "You're signed in again",
  "desktop.blocked.title": "Ellmgate is paused",
  "desktop.blocked.resume": "Ellmgate resumes on its own as soon as the block is lifted.",
  "desktop.blocked.watching": "Checking automatically",
  "desktop.provision.warning.cachedTitle": "Using saved settings",
  "desktop.window.minimize": "Minimize",
  "desktop.window.maximize": "Maximize",
  "desktop.window.restore": "Restore Down",
  "desktop.window.close": "Close",
}

export type DesktopMessages = typeof messages
