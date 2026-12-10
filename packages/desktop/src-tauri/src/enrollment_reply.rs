use ellmgate_engine_api::common::Data;
use ellmgate_engine_api::enrollment::EnrollmentStatus;
use ellmgate_engine_api::errors::ErrorResponse;
use serde::Serialize;
use serde::de::DeserializeOwned;

const OK: u16 = 200;

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnrollmentRefusal {
    pub status: u16,
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<u32>)]
    pub retry_after_seconds: Option<u64>,
}

#[derive(Clone, Debug, Serialize, specta::Type, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum EngineReply {
    Status { enrollment: EnrollmentStatus },
    Refused { refusal: EnrollmentRefusal },
    Unexpected,
}

fn data<T: DeserializeOwned>(body: &str) -> Option<T> {
    serde_json::from_str::<Data<T>>(body)
        .ok()
        .map(Data::into_inner)
}

fn refused(status: u16, body: &str) -> Option<EngineReply> {
    let response =
        ErrorResponse::decode(body.as_bytes()).filter(|response| response.status() == status)?;
    Some(EngineReply::Refused {
        refusal: EnrollmentRefusal {
            status,
            code: response.code().to_string(),
            retry_after_seconds: response.error.retry_after_seconds,
        },
    })
}

impl EngineReply {
    pub(crate) fn from_engine(status: u16, body: &str) -> Self {
        let reply = match status {
            OK => data(body).map(|enrollment| Self::Status { enrollment }),
            400..=599 => refused(status, body),
            _ => None,
        };
        reply.unwrap_or(Self::Unexpected)
    }
}

#[cfg(test)]
#[path = "enrollment_reply_tests.rs"]
mod tests;
