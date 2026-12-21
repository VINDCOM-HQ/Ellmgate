import build from "./built-in-harness/build.json"
import plan from "./built-in-harness/plan.json"
import spec from "./built-in-harness/spec.json"
import harness from "./built-in-harness/harness.json"
import general from "./built-in-harness/general.json"
import explore from "./built-in-harness/explore.json"
import orchestrator from "./built-in-harness/orchestrator.json"
import securityReview from "./built-in-harness/security-review.json"
import codeReview from "./built-in-harness/code-review.json"
import testWriter from "./built-in-harness/test-writer.json"
import documentation from "./built-in-harness/documentation.json"

export namespace BuiltInHarnessFiles {
  export const ALL: readonly unknown[] = [
    build,
    plan,
    spec,
    harness,
    general,
    explore,
    orchestrator,
    securityReview,
    codeReview,
    testWriter,
    documentation,
  ]
}
