use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LessonKind {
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

pub(crate) const KINDS: [LessonKind; 12] = [
    LessonKind::ReadFailingTestFirst,
    LessonKind::RunTargetedTestsBeforeFull,
    LessonKind::CheckTypesBeforeTests,
    LessonKind::InspectCallersBeforeChangingSignature,
    LessonKind::PreferExistingHelper,
    LessonKind::SplitChangeByModule,
    LessonKind::ReproduceBeforeFixing,
    LessonKind::UpdateDocsWithCode,
    LessonKind::AddRegressionTest,
    LessonKind::CheckConfigSchema,
    LessonKind::NarrowSearchScope,
    LessonKind::VerifyGeneratedFiles,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Area {
    Tests,
    Docs,
    Config,
    Types,
    Build,
    GeneratedFiles,
}

pub(crate) const AREAS: [Area; 6] = [
    Area::Tests,
    Area::Docs,
    Area::Config,
    Area::Types,
    Area::Build,
    Area::GeneratedFiles,
];

impl Area {
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::Tests => "tests",
            Self::Docs => "docs",
            Self::Config => "config",
            Self::Types => "types",
            Self::Build => "build",
            Self::GeneratedFiles => "generated_files",
        }
    }

    pub(crate) fn named(name: &str) -> Option<Self> {
        AREAS.into_iter().find(|area| area.name() == name)
    }
}

impl LessonKind {
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::ReadFailingTestFirst => "read_failing_test_first",
            Self::RunTargetedTestsBeforeFull => "run_targeted_tests_before_full",
            Self::CheckTypesBeforeTests => "check_types_before_tests",
            Self::InspectCallersBeforeChangingSignature => {
                "inspect_callers_before_changing_signature"
            }
            Self::PreferExistingHelper => "prefer_existing_helper",
            Self::SplitChangeByModule => "split_change_by_module",
            Self::ReproduceBeforeFixing => "reproduce_before_fixing",
            Self::UpdateDocsWithCode => "update_docs_with_code",
            Self::AddRegressionTest => "add_regression_test",
            Self::CheckConfigSchema => "check_config_schema",
            Self::NarrowSearchScope => "narrow_search_scope",
            Self::VerifyGeneratedFiles => "verify_generated_files",
        }
    }

    pub(crate) fn named(name: &str) -> Option<Self> {
        KINDS.into_iter().find(|kind| kind.name() == name)
    }

    pub(crate) const fn sentence(self) -> &'static str {
        match self {
            Self::ReadFailingTestFirst => {
                "Read the failing test before changing the code it covers."
            }
            Self::RunTargetedTestsBeforeFull => {
                "Run the tests closest to the change before the full suite."
            }
            Self::CheckTypesBeforeTests => "Run the type check before running the tests.",
            Self::InspectCallersBeforeChangingSignature => {
                "Look at every caller before changing a function signature."
            }
            Self::PreferExistingHelper => "Look for an existing helper before writing a new one.",
            Self::SplitChangeByModule => "Make the change one module at a time.",
            Self::ReproduceBeforeFixing => "Reproduce the problem before changing code.",
            Self::UpdateDocsWithCode => "Update the matching documentation with the code.",
            Self::AddRegressionTest => "Add a test that fails without the fix.",
            Self::CheckConfigSchema => {
                "Check the configuration schema before changing configuration."
            }
            Self::NarrowSearchScope => "Search a narrow part of the project first.",
            Self::VerifyGeneratedFiles => {
                "Regenerate and compare generated files after changing their source."
            }
        }
    }

    pub(crate) const fn cue(self) -> &'static str {
        match self {
            Self::ReadFailingTestFirst => "failing test fix bug",
            Self::RunTargetedTestsBeforeFull => "tests suite slow run",
            Self::CheckTypesBeforeTests => "types typecheck compile errors",
            Self::InspectCallersBeforeChangingSignature => "signature callers rename refactor",
            Self::PreferExistingHelper => "helper utility duplicate",
            Self::SplitChangeByModule => "module large change refactor",
            Self::ReproduceBeforeFixing => "bug reproduce error crash",
            Self::UpdateDocsWithCode => "docs documentation readme",
            Self::AddRegressionTest => "regression test bug fix",
            Self::CheckConfigSchema => "config configuration schema settings",
            Self::NarrowSearchScope => "search find locate",
            Self::VerifyGeneratedFiles => "generated codegen schema sdk",
        }
    }
}

pub(crate) fn note(kind: LessonKind, subject: Option<&str>) -> String {
    match subject {
        Some(subject) => format!("{} Applies to: {subject}.", kind.sentence()),
        None => String::from(kind.sentence()),
    }
}

pub(crate) fn cue(kind: LessonKind, subject: Option<&str>) -> String {
    let mut words: Vec<String> = crate::memory::tokenize(kind.cue());
    words.extend(crate::memory::tokenize(kind.name()));
    words.extend(subject.map(crate::memory::tokenize).unwrap_or_default());
    let mut seen = std::collections::HashSet::new();
    words.retain(|word| seen.insert(word.clone()));
    words.join(" ")
}

#[cfg(test)]
#[path = "kinds_tests.rs"]
mod tests;
