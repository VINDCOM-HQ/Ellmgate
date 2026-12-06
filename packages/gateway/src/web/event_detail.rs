use ellmgate_gateway_api::web::{WebAccessDetail, WebEgressDetail};
use ellmgate_web_category_pack::{DenialCode, Reason};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventDetail {
    pub detail: WebAccessDetail,
    pub category_id: Option<String>,
}

impl EventDetail {
    pub const fn of(detail: WebAccessDetail) -> Self {
        Self {
            detail,
            category_id: None,
        }
    }

    pub fn from_reason(reason: &Reason) -> Self {
        Self {
            detail: access_detail(reason.code()),
            category_id: reason.category_id().map(str::to_string),
        }
    }
}

pub const fn access_detail(code: DenialCode) -> WebAccessDetail {
    match code {
        DenialCode::Policy => WebAccessDetail::Policy,
        DenialCode::Category => WebAccessDetail::Category,
        DenialCode::ThreatFeed => WebAccessDetail::ThreatFeed,
        DenialCode::UnrecognisedHost => WebAccessDetail::UnrecognisedHost,
        DenialCode::CategoriesUnavailable => WebAccessDetail::CategoriesUnavailable,
        DenialCode::ThreatFeedUnavailable => WebAccessDetail::ThreatFeedUnavailable,
    }
}

pub const fn egress_detail(code: DenialCode) -> WebEgressDetail {
    match code {
        DenialCode::Policy => WebEgressDetail::Policy,
        DenialCode::Category => WebEgressDetail::Category,
        DenialCode::ThreatFeed => WebEgressDetail::ThreatFeed,
        DenialCode::UnrecognisedHost => WebEgressDetail::UnrecognisedHost,
        DenialCode::CategoriesUnavailable => WebEgressDetail::CategoriesUnavailable,
        DenialCode::ThreatFeedUnavailable => WebEgressDetail::ThreatFeedUnavailable,
    }
}
