use serde::{Deserialize, Serialize};

use crate::common::List;
use crate::timestamp::Timestamp;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeLabel {
    pub loop_id: String,
    pub index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonEvidence {
    pub loop_id: String,
    pub session_id: String,
    pub candidate: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonProvenance {
    pub persona: String,
    pub harness_version: u64,
    pub provider_id: String,
    pub model_id: String,
    pub recorded_at: Timestamp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LessonKind {
    ReadFailingTestFirst,
    RunTargetedTestsBeforeFull,
    CheckTypesBeforeTests,
    InspectCallersBeforeChangingSignature,
    PreferExistingHelper,
    SplitChangeByModule,
    ReproduceBeforeFixing,
    UpdateDocsWithCode,
    AddRegressionTest,
    CheckConfigSchema,
    NarrowSearchScope,
    VerifyGeneratedFiles,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LessonStatus {
    Pending,
    Kept,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessLesson {
    pub id: String,
    pub workspace_path: String,
    pub persona: String,
    pub kind: LessonKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    pub note: String,
    pub status: LessonStatus,
    pub evidence: LessonEvidence,
    pub provenance: LessonProvenance,
    pub created_at: Timestamp,
    pub expires_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_at: Option<Timestamp>,
    pub wins: u32,
    pub losses: u32,
    pub retired: bool,
}

pub type HarnessLessonList = List<HarnessLesson>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonsCleared {
    pub removed_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImprovementPhase {
    Starting,
    Base,
    Proposing,
    Probing,
    Composing,
    Selecting,
    Applying,
    Reflecting,
    Finished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImprovementProbeStatus {
    Waiting,
    Running,
    Finished,
    Failed,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeProgress {
    pub index: u32,
    pub session_id: String,
    pub status: ImprovementProbeStatus,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImprovementProgressEvent {
    pub session_id: String,
    pub loop_id: String,
    pub phase: ImprovementPhase,
    pub probes: Vec<ProbeProgress>,
    pub cost_usd: f64,
    pub ceiling_usd: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_lesson: Option<HarnessLesson>,
}
