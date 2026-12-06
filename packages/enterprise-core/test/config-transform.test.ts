import { test, expect, describe } from "bun:test"
import { ConfigTransform } from "@vindcom/platform-core/config/config-transform"

describe("ConfigTransform.normalizeProviderId — AWS SageMaker", () => {
  test("maps friendly SageMaker names to the canonical id", () => {
    expect(ConfigTransform.normalizeProviderId("AWS SageMaker")).toBe("aws-sagemaker")
    expect(ConfigTransform.normalizeProviderId("Amazon SageMaker")).toBe("aws-sagemaker")
    expect(ConfigTransform.normalizeProviderId("sagemaker")).toBe("aws-sagemaker")
    expect(ConfigTransform.normalizeProviderId("amazon-sagemaker")).toBe("aws-sagemaker")
  })

  test("the canonical id passes through unchanged", () => {
    expect(ConfigTransform.normalizeProviderId("aws-sagemaker")).toBe("aws-sagemaker")
  })

  test("does not collide with the existing Bedrock alias", () => {
    expect(ConfigTransform.normalizeProviderId("AWS Bedrock")).toBe("amazon-bedrock")
  })
})
