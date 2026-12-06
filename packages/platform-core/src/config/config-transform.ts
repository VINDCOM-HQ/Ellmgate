export namespace ConfigTransform {
  const PROVIDER_ALIASES: Record<string, string> = {
    "aws bedrock": "amazon-bedrock",
    "aws-bedrock": "amazon-bedrock",
    bedrock: "amazon-bedrock",
    "aws sagemaker": "aws-sagemaker",
    "amazon sagemaker": "aws-sagemaker",
    "amazon-sagemaker": "aws-sagemaker",
    sagemaker: "aws-sagemaker",
    "azure foundry": "azure",
    "azure-foundry": "azure",
    "azure ai foundry": "azure",
    "azure-ai-foundry": "azure",
    "azure openai": "azure",
    "azure-openai": "azure",
    "google ai": "google",
    "google vertex": "google-vertex",
    vertex: "google-vertex",
    "vertex ai": "google-vertex",
    "vertex-ai": "google-vertex",
    "together ai": "togetherai",
    together: "togetherai",
    "deep infra": "deepinfra",
    fireworks: "fireworks-ai",
    "fireworks ai": "fireworks-ai",
    "fireworks.ai": "fireworks-ai",
    "x ai": "xai",
    "x.ai": "xai",
    cloudflare: "cloudflare-workers-ai",
    sap: "sap-ai-core",
  }

  export function normalizeProviderId(id: string): string {
    const lower = id.toLowerCase().trim()
    return PROVIDER_ALIASES[lower] ?? lower
  }
}
