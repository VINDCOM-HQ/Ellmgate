use std::collections::BTreeMap;

use crate::agents::ClientAppName;
use crate::harness::{
    CANDIDATES_MAX, CHECK_SCRIPT_CONTENT_MAX_LEN, CHECK_SCRIPT_NAME_MAX_LEN, CHECK_SCRIPTS_MAX,
    CheckScript, DELEGATE_PROMPT_MAX_LEN, DELEGATION_DEPTH_MAX, DELEGATION_PARALLEL_MAX,
    DELEGATION_TARGETS_MAX, DIGEST_LEN, HARNESS_VERSION_MAX, HEAVY_SHELL_MAX, HarnessDefinition,
    HarnessDelegation, HarnessImprovement, HarnessLimits, IMPROVEMENT_AGENTS_MAX,
    ImprovementAgents, ImprovementPolicy, LESSONS_KEPT_MAX, MAX_RETRIES_MAX, MAX_STEPS_MAX,
    NAME_MAX_LEN, REMINDER_MAX_LEN, RESOURCE_BUFFER_PERCENT_MAX, SKILLS_MAX, SPEND_CEILING_USD_MAX,
    SUBAGENT_DEPTH_MAX, SUBAGENT_QUEUED_MAX, SUBAGENT_RUNNING_MAX, SubagentPolicy,
    TOOL_GUIDANCE_MAX, TOOL_GUIDANCE_MAX_LEN, TOOL_NAME_MAX_LEN, TOOL_PATTERN_SUFFIX, TOOL_SET_MAX,
    TRIGGERS_MAX, Trigger, TriggerAction, WALL_TIME_MINUTES_MAX, WORKING_RULES_MAX_LEN,
    is_agent_name,
};
use crate::managed_config::ManagedConfigV2;
use crate::validate::{Issue, IssueCode, escape_pointer};
use crate::validate_rules::duplicates;

fn shape(path: String, message: &str) -> Issue {
    Issue::new(path, IssueCode::InvalidShape, message)
}

fn text_over(text: &str, max: usize, path: String) -> Option<Issue> {
    (text.chars().count() > max).then(|| shape(path, "the text is too long"))
}

fn count_over(count: usize, max: usize, path: String) -> Option<Issue> {
    (count > max).then(|| shape(path, "the list has too many entries"))
}

fn outside(value: Option<u32>, min: u32, max: u32, path: String) -> Option<Issue> {
    value
        .filter(|value| !(min..=max).contains(value))
        .map(|_| shape(path, "the number is outside its bounds"))
}

fn is_tool_text(text: &str, max: usize) -> bool {
    !text.is_empty()
        && text.len() <= max
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-'))
}

fn is_tool_name(name: &str) -> bool {
    is_tool_text(name, TOOL_NAME_MAX_LEN)
}

fn is_tool_set_entry(entry: &str) -> bool {
    is_tool_name(entry)
        || entry
            .strip_suffix(TOOL_PATTERN_SUFFIX)
            .is_some_and(|prefix| {
                is_tool_text(prefix, TOOL_NAME_MAX_LEN - TOOL_PATTERN_SUFFIX.len())
            })
}

fn is_check_script_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= CHECK_SCRIPT_NAME_MAX_LEN
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn is_digest(digest: &str) -> bool {
    digest.len() == DIGEST_LEN
        && digest
            .chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c))
}

pub(crate) fn harness_config_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    let personas = config
        .personas
        .iter()
        .enumerate()
        .filter_map(|(index, persona)| persona.harness.as_ref().map(|harness| (index, harness)))
        .flat_map(|(index, harness)| {
            harness_issues(harness, &format!("{prefix}/personas/{index}/harness"))
        });
    personas
        .chain(availability_issues(&config.agent_availability, prefix))
        .chain(subagent_policy_issues(
            config.subagent_policy.as_ref(),
            prefix,
        ))
        .chain(improvement_policy_issues(
            config.improvement_policy.as_ref(),
            prefix,
        ))
        .collect()
}

fn harness_issues(harness: &HarnessDefinition, base: &str) -> Vec<Issue> {
    let version = (!(1..=HARNESS_VERSION_MAX).contains(&harness.version)).then(|| {
        shape(
            format!("{base}/version"),
            "the version is outside its bounds",
        )
    });
    let rules = harness
        .working_rules
        .as_deref()
        .and_then(|text| text_over(text, WORKING_RULES_MAX_LEN, format!("{base}/workingRules")));
    let mut issues: Vec<Issue> = version.into_iter().chain(rules).collect();
    issues.extend(tool_issues(harness, base));
    if let Some(delegation) = &harness.delegation {
        issues.extend(delegation_issues(delegation, &format!("{base}/delegation")));
    }
    issues.extend(skill_issues(harness.skills.as_deref(), base));
    if let Some(scripts) = &harness.check_scripts {
        issues.extend(check_script_issues(
            scripts,
            &format!("{base}/checkScripts"),
        ));
    }
    if let Some(triggers) = &harness.triggers {
        issues.extend(trigger_issues(triggers, &format!("{base}/triggers")));
    }
    issues.extend(limit_issues(harness.limits.as_ref(), base));
    issues.extend(improvement_issues(harness.improvement.as_ref(), base));
    issues.extend(harness.lessons.and_then(|lessons| {
        outside(
            Some(lessons.max_kept),
            0,
            LESSONS_KEPT_MAX,
            format!("{base}/lessons/maxKept"),
        )
    }));
    issues
}

fn tool_issues(harness: &HarnessDefinition, base: &str) -> Vec<Issue> {
    let set = harness.tool_set.as_deref().unwrap_or_default();
    let set_issues = count_over(set.len(), TOOL_SET_MAX, format!("{base}/toolSet")).into_iter();
    let names = set
        .iter()
        .enumerate()
        .filter(|(_, entry)| !is_tool_set_entry(entry))
        .map(|(index, _)| {
            shape(
                format!("{base}/toolSet/{index}"),
                "not a tool name or pattern",
            )
        });
    let guidance = harness.tool_guidance.as_ref();
    let guidance_count = guidance.and_then(|entries| {
        count_over(
            entries.len(),
            TOOL_GUIDANCE_MAX,
            format!("{base}/toolGuidance"),
        )
    });
    let entries = guidance.into_iter().flatten().flat_map(|(tool, text)| {
        let path = format!("{base}/toolGuidance/{}", escape_pointer(tool));
        let key = (!is_tool_name(tool)).then(|| shape(path.clone(), "not a tool name"));
        key.into_iter()
            .chain(text_over(text, TOOL_GUIDANCE_MAX_LEN, path))
    });
    set_issues
        .chain(names)
        .chain(guidance_count)
        .chain(entries)
        .collect()
}

fn delegation_issues(delegation: &HarnessDelegation, base: &str) -> Vec<Issue> {
    let targets = delegation.targets.as_deref().unwrap_or_default();
    let names = targets.iter().enumerate().filter_map(|(index, target)| {
        let path = format!("{base}/targets/{index}");
        if target.is_empty() {
            Some(shape(path, "the name must not be empty"))
        } else {
            text_over(target, NAME_MAX_LEN, path)
        }
    });
    count_over(
        targets.len(),
        DELEGATION_TARGETS_MAX,
        format!("{base}/targets"),
    )
    .into_iter()
    .chain(names)
    .chain(outside(
        delegation.max_depth,
        0,
        DELEGATION_DEPTH_MAX,
        format!("{base}/maxDepth"),
    ))
    .chain(outside(
        delegation.max_parallel,
        1,
        DELEGATION_PARALLEL_MAX,
        format!("{base}/maxParallel"),
    ))
    .collect()
}

fn skill_issues(skills: Option<&[String]>, base: &str) -> Vec<Issue> {
    let skills = skills.unwrap_or_default();
    count_over(skills.len(), SKILLS_MAX, format!("{base}/skills"))
        .into_iter()
        .chain(skills.iter().enumerate().filter_map(|(index, skill)| {
            text_over(skill, NAME_MAX_LEN, format!("{base}/skills/{index}"))
        }))
        .collect()
}

fn single_script_issues(script: &CheckScript, path: &str) -> Vec<Issue> {
    let name = (!is_check_script_name(&script.name))
        .then(|| shape(format!("{path}/name"), "not a check script name"));
    let digest_path = format!("{path}/digest");
    let digest = if !is_digest(&script.digest) {
        Some(shape(
            digest_path,
            "the digest must be 64 lowercase hex digits",
        ))
    } else if !script.digest_matches() {
        Some(Issue::new(
            digest_path,
            IssueCode::DigestMismatch,
            "the digest is not the SHA-256 of the content",
        ))
    } else {
        None
    };
    let content = text_over(
        &script.content,
        CHECK_SCRIPT_CONTENT_MAX_LEN,
        format!("{path}/content"),
    );
    name.into_iter().chain(digest).chain(content).collect()
}

fn check_script_issues(scripts: &[CheckScript], base: &str) -> Vec<Issue> {
    let each = scripts
        .iter()
        .enumerate()
        .flat_map(|(index, script)| single_script_issues(script, &format!("{base}/{index}")));
    count_over(scripts.len(), CHECK_SCRIPTS_MAX, base.to_string())
        .into_iter()
        .chain(each)
        .chain(duplicates(
            scripts.iter().map(|script| script.name.as_str()),
            base,
            "name",
        ))
        .collect()
}

fn trigger_issues(triggers: &[Trigger], base: &str) -> Vec<Issue> {
    let each = triggers.iter().enumerate().flat_map(|(index, trigger)| {
        action_issues(&trigger.action, &format!("{base}/{index}/action"))
    });
    count_over(triggers.len(), TRIGGERS_MAX, base.to_string())
        .into_iter()
        .chain(each)
        .collect()
}

fn action_issues(action: &TriggerAction, path: &str) -> Vec<Issue> {
    match action {
        TriggerAction::RunScript { script } => (!is_check_script_name(script))
            .then(|| shape(format!("{path}/script"), "not a check script name"))
            .into_iter()
            .collect(),
        TriggerAction::DelegateCheck { persona, prompt } => (!is_agent_name(persona))
            .then(|| shape(format!("{path}/persona"), "not an agent name"))
            .into_iter()
            .chain(text_over(
                prompt,
                DELEGATE_PROMPT_MAX_LEN,
                format!("{path}/prompt"),
            ))
            .collect(),
        TriggerAction::Remind { text } => text_over(text, REMINDER_MAX_LEN, format!("{path}/text"))
            .into_iter()
            .collect(),
    }
}

fn limit_issues(limits: Option<&HarnessLimits>, base: &str) -> Vec<Issue> {
    let Some(limits) = limits else {
        return Vec::new();
    };
    let path = |member: &str| format!("{base}/limits/{member}");
    [
        outside(limits.max_steps, 1, MAX_STEPS_MAX, path("maxSteps")),
        outside(
            limits.wall_time_minutes,
            1,
            WALL_TIME_MINUTES_MAX,
            path("wallTimeMinutes"),
        ),
        outside(limits.max_retries, 0, MAX_RETRIES_MAX, path("maxRetries")),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn improvement_issues(improvement: Option<&HarnessImprovement>, base: &str) -> Vec<Issue> {
    let Some(improvement) = improvement else {
        return Vec::new();
    };
    let ceiling = improvement
        .spend_ceiling_usd
        .filter(|usd| !(*usd > 0.0 && *usd <= SPEND_CEILING_USD_MAX))
        .map(|_| {
            shape(
                format!("{base}/improvement/spendCeilingUsd"),
                "the spend ceiling is outside its bounds",
            )
        });
    outside(
        Some(improvement.candidates),
        1,
        CANDIDATES_MAX,
        format!("{base}/improvement/candidates"),
    )
    .into_iter()
    .chain(ceiling)
    .collect()
}

fn availability_issues(
    availability: &BTreeMap<String, Vec<ClientAppName>>,
    prefix: &str,
) -> Vec<Issue> {
    availability
        .keys()
        .filter(|name| !is_agent_name(name))
        .map(|name| {
            shape(
                format!("{prefix}/agentAvailability/{}", escape_pointer(name)),
                "not an agent name",
            )
        })
        .collect()
}

fn subagent_policy_issues(policy: Option<&SubagentPolicy>, prefix: &str) -> Vec<Issue> {
    let Some(policy) = policy else {
        return Vec::new();
    };
    let path = |member: &str| format!("{prefix}/subagentPolicy/{member}");
    [
        outside(policy.max_depth, 0, SUBAGENT_DEPTH_MAX, path("maxDepth")),
        outside(
            policy.max_running,
            1,
            SUBAGENT_RUNNING_MAX,
            path("maxRunning"),
        ),
        outside(policy.max_queued, 0, SUBAGENT_QUEUED_MAX, path("maxQueued")),
        outside(
            policy.max_heavy_shell,
            1,
            HEAVY_SHELL_MAX,
            path("maxHeavyShell"),
        ),
        outside(
            policy.resource_buffer_percent,
            0,
            RESOURCE_BUFFER_PERCENT_MAX,
            path("resourceBufferPercent"),
        ),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn improvement_policy_issues(policy: Option<&ImprovementPolicy>, prefix: &str) -> Vec<Issue> {
    let Some(ImprovementAgents::Named(names)) = policy.map(|policy| &policy.agents) else {
        return Vec::new();
    };
    let base = format!("{prefix}/improvementPolicy/agents");
    count_over(names.len(), IMPROVEMENT_AGENTS_MAX, base.clone())
        .into_iter()
        .chain(
            names
                .iter()
                .enumerate()
                .filter(|(_, name)| !is_agent_name(name))
                .map(|(index, _)| shape(format!("{base}/{index}"), "not an agent name")),
        )
        .collect()
}
