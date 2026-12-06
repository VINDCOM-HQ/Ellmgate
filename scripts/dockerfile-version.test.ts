import path from "node:path"
import { describeImageVersions } from "./dockerfile-version.test-support"

describeImageVersions({
  name: "Community",
  root: path.join(import.meta.dir, ".."),
  patterns: ["packages/*/Dockerfile", "packages/*/*/Dockerfile"],
  required: ["packages/admin-console/Dockerfile", "packages/gateway/Dockerfile", "packages/webui/Dockerfile"],
})
