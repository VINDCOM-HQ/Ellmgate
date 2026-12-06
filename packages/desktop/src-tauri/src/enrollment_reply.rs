use ellmgate_engine_api::common::Data;
use ellmgate_engine_api::enrollment::{
    EnrollmentConfirmed, EnrollmentPrepared, EnrollmentStatus, EnrollmentUnenrolled,
};
use ellmgate_engine_api::errors::ErrorResponse;
use serde::Serialize;
use serde::de::DeserializeOwned;

const NO_PENDING_CODE: &str = "no_pending_enrollment";
const CONFLICT: u16 = 409;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Expected {
    Status,
    Prepared,
    Confirmed,
    Cancelled,
    Unenrolled,
}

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
    Prepared { prepared: EnrollmentPrepared },
    Confirmed { confirmed: EnrollmentConfirmed },
    Cancelled,
    Unenrolled { unenrolled: EnrollmentUnenrolled },
    Refused { refusal: EnrollmentRefusal },
    Declined,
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
    pub(crate) fn from_engine(expected: Expected, status: u16, body: &str) -> Self {
        let reply = match (expected, status) {
            (Expected::Status, 200) => data(body).map(|enrollment| Self::Status { enrollment }),
            (Expected::Prepared, 201) => data(body).map(|prepared| Self::Prepared { prepared }),
            (Expected::Confirmed, 200) => data(body).map(|confirmed| Self::Confirmed { confirmed }),
            (Expected::Unenrolled, 200) => {
                data(body).map(|unenrolled| Self::Unenrolled { unenrolled })
            }
            (Expected::Cancelled, 204) => Some(Self::Cancelled),
            (_, 400..=599) => refused(status, body),
            _ => None,
        };
        reply.unwrap_or(Self::Unexpected)
    }

    pub(crate) fn no_pending() -> Self {
        Self::Refused {
            refusal: EnrollmentRefusal {
                status: CONFLICT,
                code: String::from(NO_PENDING_CODE),
                retry_after_seconds: None,
            },
        }
    }
}

#[cfg(test)]
#[path = "enrollment_reply_tests.rs"]
mod tests;
