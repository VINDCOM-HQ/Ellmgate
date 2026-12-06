use super::*;

#[test]
fn accepts_well_formed_aws_regions() {
    for r in [
        "us-east-1",
        "eu-west-3",
        "ap-southeast-2",
        "us-gov-west-1",
        "cn-north-1",
    ] {
        assert!(is_valid_aws_region(r), "{r} should be valid");
    }
}

#[test]
fn rejects_region_tokens_that_smuggle_hosts_or_urls() {
    for r in [
        "",
        "-us-east-1",
        "us-east-1-",
        "us--east-1",
        "US-EAST-1",
        "us_east_1",
        "bedrock-runtime.us-east-1.amazonaws.com",
        "169.254.169.254",
        "http://169.254.169.254/latest/meta-data",
        "us-east-1/../../",
        "us-east-1@evil.example",
        "us-east-1:443",
    ] {
        assert!(!is_valid_aws_region(r), "{r:?} should be rejected");
    }
}

#[test]
fn australia_region_prefixes_claude_sonnet_4_5_with_au() {
    assert_eq!(
        resolve_bedrock_model_id("ap-southeast-2", "anthropic.claude-sonnet-4-5"),
        "au.anthropic.claude-sonnet-4-5"
    );
}

#[test]
fn us_region_prefixes_claude_with_us() {
    assert_eq!(
        resolve_bedrock_model_id("us-east-1", "anthropic.claude-3-5-sonnet-20241022-v2:0"),
        "us.anthropic.claude-3-5-sonnet-20241022-v2:0"
    );
}

#[test]
fn already_prefixed_id_passes_through_unchanged() {
    for id in [
        "us.anthropic.claude-3-5-sonnet-20241022-v2:0",
        "eu.anthropic.claude-3-5-sonnet-20241022-v2:0",
        "apac.anthropic.claude-sonnet-4-5",
        "au.anthropic.claude-sonnet-4-5",
        "jp.anthropic.claude-sonnet-4-5",
        "global.anthropic.claude-sonnet-4-5-20250929-v1:0",
    ] {
        assert_eq!(resolve_bedrock_model_id("us-east-1", id), id);
    }
}

#[test]
fn gov_cloud_region_does_not_prefix_claude() {
    assert_eq!(
        resolve_bedrock_model_id("us-gov-west-1", "anthropic.claude-3-5-sonnet-20241022-v2:0"),
        "anthropic.claude-3-5-sonnet-20241022-v2:0"
    );
}

#[test]
fn non_inference_profile_model_unchanged() {
    assert_eq!(
        resolve_bedrock_model_id("us-east-1", "amazon.titan-text-express-v1"),
        "amazon.titan-text-express-v1"
    );
}

#[test]
fn apac_and_tokyo_use_their_own_prefixes() {
    assert_eq!(
        resolve_bedrock_model_id(
            "ap-southeast-2",
            "anthropic.claude-3-5-sonnet-20241022-v2:0"
        ),
        "apac.anthropic.claude-3-5-sonnet-20241022-v2:0"
    );
    assert_eq!(
        resolve_bedrock_model_id("ap-southeast-1", "anthropic.claude-sonnet-4-5"),
        "apac.anthropic.claude-sonnet-4-5"
    );
    assert_eq!(
        resolve_bedrock_model_id("ap-northeast-1", "anthropic.claude-sonnet-4-5"),
        "jp.anthropic.claude-sonnet-4-5"
    );
}

#[test]
fn eu_prefixes_only_when_region_and_model_match() {
    assert_eq!(
        resolve_bedrock_model_id("eu-west-1", "anthropic.claude-3-5-sonnet-20241022-v2:0"),
        "eu.anthropic.claude-3-5-sonnet-20241022-v2:0"
    );
    assert_eq!(
        resolve_bedrock_model_id("eu-west-1", "amazon.titan-text-express-v1"),
        "amazon.titan-text-express-v1"
    );
}

#[test]
fn profile_families_resolve_per_geography() {
    for (region, model, expected) in [
        (
            "us-west-2",
            "amazon.nova-pro-v1:0",
            "us.amazon.nova-pro-v1:0",
        ),
        (
            "us-east-2",
            "amazon.nova-premier-v1:0",
            "us.amazon.nova-premier-v1:0",
        ),
        (
            "us-east-1",
            "amazon.nova-2-lite-v1:0",
            "us.amazon.nova-2-lite-v1:0",
        ),
        ("us-east-1", "deepseek.r1-v1:0", "us.deepseek.r1-v1:0"),
        (
            "us-east-1",
            "meta.llama3-2-1b-instruct-v1:0",
            "meta.llama3-2-1b-instruct-v1:0",
        ),
        (
            "eu-central-1",
            "meta.llama3-2-1b-instruct-v1:0",
            "eu.meta.llama3-2-1b-instruct-v1:0",
        ),
        (
            "eu-west-3",
            "mistral.pixtral-large-2502-v1:0",
            "eu.mistral.pixtral-large-2502-v1:0",
        ),
        (
            "eu-north-1",
            "amazon.nova-micro-v1:0",
            "eu.amazon.nova-micro-v1:0",
        ),
        ("eu-west-1", "amazon.nova-pro-v1:0", "amazon.nova-pro-v1:0"),
        (
            "eu-central-2",
            "anthropic.claude-3-5-sonnet-20241022-v2:0",
            "anthropic.claude-3-5-sonnet-20241022-v2:0",
        ),
        (
            "ap-northeast-1",
            "amazon.nova-lite-v1:0",
            "jp.amazon.nova-lite-v1:0",
        ),
        (
            "ap-northeast-1",
            "amazon.nova-premier-v1:0",
            "amazon.nova-premier-v1:0",
        ),
        (
            "ap-southeast-4",
            "anthropic.claude-haiku-4-5-20251001-v1:0",
            "au.anthropic.claude-haiku-4-5-20251001-v1:0",
        ),
        (
            "ap-southeast-2",
            "amazon.nova-pro-v1:0",
            "apac.amazon.nova-pro-v1:0",
        ),
        (
            "ap-south-1",
            "anthropic.claude-sonnet-4-5",
            "apac.anthropic.claude-sonnet-4-5",
        ),
        (
            "ca-central-1",
            "anthropic.claude-sonnet-4-5",
            "anthropic.claude-sonnet-4-5",
        ),
        (
            "sa-east-1",
            "amazon.nova-lite-v1:0",
            "amazon.nova-lite-v1:0",
        ),
    ] {
        assert_eq!(
            resolve_bedrock_model_id(region, model),
            expected,
            "{region} {model}"
        );
    }
}

#[test]
fn model_ids_without_a_vendor_segment_are_left_alone() {
    for model in [
        "arn:aws:bedrock:us-east-1:123456789012:inference-profile/claude-team",
        "claude-sonnet-4-5",
        "",
    ] {
        assert_eq!(resolve_bedrock_model_id("us-east-1", model), model);
    }
}
