import type { BootAction, BootStage } from "../panel/protocol"

export function bootStageText(stage: BootStage): string {
  switch (stage) {
    case "starting_engine":
      return "Starting the Ellmgate engine…"
    case "reading_settings":
      return "Getting the sign-in settings from your admin console…"
  }
}

export function bootActionLabel(action: BootAction): string {
  switch (action) {
    case "retry":
      return "Try again"
    case "enrol":
      return "Enrol Device"
    case "enrolmentStatus":
      return "Enrolment Status"
    case "unenrol":
      return "Unenrol Device"
    case "showLog":
      return "Show Log"
  }
}
