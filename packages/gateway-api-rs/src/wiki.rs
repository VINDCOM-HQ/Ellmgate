use serde::{Deserialize, Serialize};

use crate::common::Data;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiSectionsQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_slug: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiSectionSummary {
    pub section_id: String,
    pub section_key: String,
    pub heading: String,
    pub page_slug: String,
    pub page_domain: String,
    pub body_md: String,
    pub classification: WikiClassification,
    pub maturity: WikiMaturity,
    pub owner_group: String,
    pub evidence_count: u32,
    pub updated_at: crate::common::Instant,
    pub revision_no: Option<i64>,
    pub author_kind: Option<WikiRevisionAuthorKind>,
    pub librarian_mode: Option<WikiLibrarianMode>,
    pub librarian_model_id: Option<String>,
    pub librarian_prompt_version: Option<i64>,
    pub trust_decision: Option<WikiTrustDecision>,
    pub trust_rationale: Option<WikiTrustRationale>,
    pub escalated: bool,
    pub related_headings: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiSectionList {
    pub data: Vec<WikiSectionSummary>,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EligibleDepartmentView {
    pub department_id: String,
    pub display_name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EligibleTeamView {
    pub team_id: String,
    pub display_name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EligibleProjectView {
    pub project_id: String,
    pub display_name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum MemoryDestination {
    User,
    Team,
    Department,
    Project,
    Enterprise,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionMemoryConsentView {
    pub memory_allowed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<MemoryDestination>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_department_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_team_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_project_id: Option<String>,
    pub eligible_departments: Vec<EligibleDepartmentView>,
    pub eligible_teams: Vec<EligibleTeamView>,
    pub eligible_projects: Vec<EligibleProjectView>,
}

pub type SessionMemoryConsent = Data<SessionMemoryConsentView>;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetSessionMemoryConsentRequest {
    pub memory_allowed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_department_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_team_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination_project_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiRetrievalQuery {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WikiClassification {
    Public,
    Internal,
    Confidential,
    Restricted,
}

impl WikiClassification {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Public => "public",
            Self::Internal => "internal",
            Self::Confidential => "confidential",
            Self::Restricted => "restricted",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WikiMaturity {
    Observed,
    Emerging,
    Established,
    Canonical,
    Deprecated,
    Quarantined,
    Rejected,
    Superseded,
}

impl WikiMaturity {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Observed => "observed",
            Self::Emerging => "emerging",
            Self::Established => "established",
            Self::Canonical => "canonical",
            Self::Deprecated => "deprecated",
            Self::Quarantined => "quarantined",
            Self::Rejected => "rejected",
            Self::Superseded => "superseded",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WikiRevisionAuthorKind {
    Librarian,
    Human,
}

impl WikiRevisionAuthorKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Librarian => "librarian",
            Self::Human => "human",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WikiLibrarianMode {
    Deterministic,
    EllmgateModel,
}

impl WikiLibrarianMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Deterministic => "deterministic",
            Self::EllmgateModel => "ellmgate_model",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WikiTrustDecision {
    Admit,
    Reject,
    Quarantine,
    Escalate,
    AutoApply,
    Promote,
    Demote,
    Supersede,
    Skip,
}

impl WikiTrustDecision {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Admit => "admit",
            Self::Reject => "reject",
            Self::Quarantine => "quarantine",
            Self::Escalate => "escalate",
            Self::AutoApply => "auto_apply",
            Self::Promote => "promote",
            Self::Demote => "demote",
            Self::Supersede => "supersede",
            Self::Skip => "skip",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WikiTrustRationale {
    SecretMaterial,
    NoSecretMaterial,
    AlreadyAdmitted,
    AmbiguousIntakeMetadata,
    AmbiguousAuthorityMetadata,
    VisibilityMismatch,
    DepartmentMismatch,
    EmptySourceBody,
    ExternalAuthority,
    RestrictedSource,
    TrustedSource,
    MissingClassificationContext,
    UntrustedMaturity,
    ClassificationDowngrade,
    Contradiction,
    LowReusableValue,
    CanonicalSection,
    LowConfidence,
    UncorroboratedSensitive,
    PolicySatisfied,
    NoFurtherPromotion,
    BelowCorroborationThreshold,
    CanonicalPromotion,
    Promoted,
    HumanApproved,
    ProposalPendingApproval,
    ProposalSkipped,
    LibrarianProposalFailed,
    WikiConflict,
    RawConversationHeading,
    TranscriptLikeWikiBody,
    NonReusableChatter,
    UnsafeTranscriptContent,
    DestinationTargetMismatch,
    PromotionReviewRequired,
}

impl WikiTrustRationale {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SecretMaterial => "secret_material",
            Self::NoSecretMaterial => "no_secret_material",
            Self::AlreadyAdmitted => "already_admitted",
            Self::AmbiguousIntakeMetadata => "ambiguous_intake_metadata",
            Self::AmbiguousAuthorityMetadata => "ambiguous_authority_metadata",
            Self::VisibilityMismatch => "visibility_mismatch",
            Self::DepartmentMismatch => "department_mismatch",
            Self::EmptySourceBody => "empty_source_body",
            Self::ExternalAuthority => "external_authority",
            Self::RestrictedSource => "restricted_source",
            Self::TrustedSource => "trusted_source",
            Self::MissingClassificationContext => "missing_classification_context",
            Self::UntrustedMaturity => "untrusted_maturity",
            Self::ClassificationDowngrade => "classification_downgrade",
            Self::Contradiction => "contradiction",
            Self::LowReusableValue => "low_reusable_value",
            Self::CanonicalSection => "canonical_section",
            Self::LowConfidence => "low_confidence",
            Self::UncorroboratedSensitive => "uncorroborated_sensitive",
            Self::PolicySatisfied => "policy_satisfied",
            Self::NoFurtherPromotion => "no_further_promotion",
            Self::BelowCorroborationThreshold => "below_corroboration_threshold",
            Self::CanonicalPromotion => "canonical_promotion",
            Self::Promoted => "promoted",
            Self::HumanApproved => "human_approved",
            Self::ProposalPendingApproval => "proposal_pending_approval",
            Self::ProposalSkipped => "proposal_skipped",
            Self::LibrarianProposalFailed => "librarian_proposal_failed",
            Self::WikiConflict => "wiki_conflict",
            Self::RawConversationHeading => "raw_conversation_heading",
            Self::TranscriptLikeWikiBody => "transcript_like_wiki_body",
            Self::NonReusableChatter => "non_reusable_chatter",
            Self::UnsafeTranscriptContent => "unsafe_transcript_content",
            Self::DestinationTargetMismatch => "destination_target_mismatch",
            Self::PromotionReviewRequired => "promotion_review_required",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiRetrievedSection {
    pub section_key: String,
    pub heading: String,
    pub classification: WikiClassification,
    pub maturity: WikiMaturity,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WikiRetrieval {
    pub text: String,
    pub sections: Vec<WikiRetrievedSection>,
}
