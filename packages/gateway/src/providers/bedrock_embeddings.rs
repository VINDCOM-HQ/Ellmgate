use super::*;

pub(super) const MAX_TITAN_EMBED_INPUTS: usize = 256;

#[must_use]
pub(super) fn titan_inputs_over_cap(count: usize) -> bool {
    count > MAX_TITAN_EMBED_INPUTS
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum BedrockEmbedFamily {
    Titan,
    Cohere,
}

impl BedrockEmbedFamily {
    pub(super) fn classify(model: &str) -> Option<Self> {
        let bare = model.split_once('.').map_or(model, |(prefix, rest)| {
            if matches!(prefix, "us" | "eu" | "apac" | "au" | "jp" | "global") {
                rest
            } else {
                model
            }
        });
        if bare.starts_with("amazon.titan-embed") {
            Some(Self::Titan)
        } else if bare.starts_with("cohere.embed") {
            Some(Self::Cohere)
        } else {
            None
        }
    }
}

pub(super) async fn invoke_embed<T: DeserializeOwned>(
    client: &BedrockClient,
    model_id: &str,
    body: &serde_json::Value,
) -> Result<T, ProviderError> {
    let bytes = serde_json::to_vec(body)
        .map_err(|_| ProviderError::Upstream(UpstreamFault::RequestNotBuilt))?;
    let response = client
        .invoke_model()
        .model_id(model_id)
        .content_type("application/json")
        .accept("application/json")
        .body(Blob::new(bytes))
        .send()
        .await
        .map_err(|e| map_sdk_send_error(&e, service_fault(&e).as_ref(), "invoke_model"))?;
    decode_invoke_body(response.body().as_ref())
}

pub(super) fn decode_invoke_body<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, ProviderError> {
    serde_json::from_slice(bytes).map_err(|_| {
        ProviderError::Parse(anyhow::anyhow!(
            "bedrock embeddings reply did not match its shape"
        ))
    })
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TitanEmbedBody<'a> {
    input_text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    dimensions: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    normalize: Option<bool>,
}

pub(super) fn build_titan_embed_body(text: &str, dimensions: Option<u32>) -> serde_json::Value {
    serde_json::to_value(TitanEmbedBody {
        input_text: text,
        dimensions,
        normalize: dimensions.map(|_| true),
    })
    .unwrap_or(serde_json::Value::Null)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TitanEmbedReply {
    embedding: Vec<f32>,
    #[serde(default)]
    input_text_token_count: u32,
}

pub(super) fn parse_titan_embed_response(reply: TitanEmbedReply) -> (Vec<f32>, u32) {
    (reply.embedding, reply.input_text_token_count)
}

pub(super) fn build_cohere_embed_body(input: &[String]) -> serde_json::Value {
    serde_json::to_value(crate::providers::cohere_body::embed_body(None, input))
        .unwrap_or(serde_json::Value::Null)
}

#[derive(Debug, Deserialize)]
pub(super) struct CohereEmbedReply {
    embeddings: CohereEmbedRows,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum CohereEmbedRows {
    Typed { float: Vec<Vec<f32>> },
    Bare(Vec<Vec<f32>>),
}

pub(super) fn parse_cohere_embed_response(reply: CohereEmbedReply) -> EmbeddingsResponse {
    let rows = match reply.embeddings {
        CohereEmbedRows::Typed { float } | CohereEmbedRows::Bare(float) => float,
    };
    EmbeddingsResponse {
        embeddings: rows
            .into_iter()
            .enumerate()
            .map(|(index, vector)| Embedding { index, vector })
            .collect(),
        prompt_tokens: 0,
    }
}

#[cfg(test)]
#[path = "bedrock_embeddings_tests.rs"]
mod tests;
