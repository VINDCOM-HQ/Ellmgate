use std::collections::BTreeSet;

use crate::agents::{
    BUILT_IN_AGENTS, BUILT_IN_PRIMARY_AGENTS, DefaultEffort, EffortPolicy, ModelStrategy, Persona,
};
use crate::managed_config::ManagedConfigV2;
use crate::models::ModelRef;
use crate::permissions::PolicyRule;
use crate::validate::{Issue, IssueCode};

pub(crate) fn semantic_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    [
        non_empty(&config.version, &format!("{prefix}/version")),
        rule_issues(
            &config.tool_permissions,
            &format!("{prefix}/toolPermissions"),
        ),
        rule_id_issues(
            &config.tool_permissions,
            &format!("{prefix}/toolPermissions"),
        ),
        persona_issues(config, prefix),
        model_issues(config, prefix),
        tool_surface_issues(config, prefix),
        built_in_issues(config, prefix),
        default_agent_issues(config, prefix),
        command_agent_issues(config, prefix),
        effort_issues(config.effort_policy.as_ref(), prefix),
        elevated_execution_issues(config.elevated_execution.as_ref(), prefix),
        crate::harness_rules::harness_config_issues(config, prefix),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn non_empty(value: &str, path: &str) -> Vec<Issue> {
    if value.trim().is_empty() {
        vec![Issue::new(
            path,
            IssueCode::EmptyValue,
            "value must not be empty",
        )]
    } else {
        Vec::new()
    }
}

fn rule_issues(rules: &[PolicyRule], base: &str) -> Vec<Issue> {
    rules
        .iter()
        .enumerate()
        .flat_map(|(index, rule)| {
            [
                non_empty(&rule.permission, &format!("{base}/{index}/permission")),
                non_empty(&rule.pattern, &format!("{base}/{index}/pattern")),
            ]
            .into_iter()
            .flatten()
        })
        .collect()
}

fn rule_id_issues(rules: &[PolicyRule], base: &str) -> Vec<Issue> {
    rules
        .iter()
        .enumerate()
        .filter_map(|(index, rule)| rule.rule_id.as_ref().map(|id| (index, id)))
        .scan(BTreeSet::new(), |seen, (index, id)| {
            Some((index, id, !seen.insert(id.clone())))
        })
        .filter(|(_, _, repeated)| *repeated)
        .map(|(index, id, _)| {
            Issue::new(
                format!("{base}/{index}/ruleId"),
                IssueCode::DuplicateName,
                format!("rule id {id} appears more than once"),
            )
        })
        .collect()
}

pub(crate) fn duplicates<'a>(
    names: impl Iterator<Item = &'a str>,
    base: &str,
    field: &str,
) -> Vec<Issue> {
    names
        .enumerate()
        .scan(BTreeSet::new(), |seen, (index, name)| {
            Some((index, name, !seen.insert(name.to_string())))
        })
        .filter(|(_, _, repeated)| *repeated)
        .map(|(index, name, _)| {
            Issue::new(
                format!("{base}/{index}/{field}"),
                IssueCode::DuplicateName,
                format!("{name} appears more than once"),
            )
        })
        .collect()
}

fn persona_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    let base = format!("{prefix}/personas");
    let per_persona = config
        .personas
        .iter()
        .enumerate()
        .flat_map(|(index, persona)| single_persona_issues(persona, &format!("{base}/{index}")));
    let repeated = duplicates(
        config.personas.iter().map(|persona| persona.name.as_str()),
        &base,
        "name",
    );
    per_persona.chain(repeated).collect()
}

fn single_persona_issues(persona: &Persona, path: &str) -> Vec<Issue> {
    let strategy = match persona.model_strategy {
        ModelStrategy::Fixed if !persona.model.as_ref().is_some_and(ModelRef::is_filled) => {
            vec![Issue::new(
                format!("{path}/model"),
                IssueCode::MissingModel,
                "a fixed model strategy needs a model",
            )]
        }
        ModelStrategy::Routed if persona.routing_rules.is_empty() => vec![Issue::new(
            format!("{path}/routingRules"),
            IssueCode::MissingRoutingRules,
            "a routed model strategy needs at least one routing rule",
        )],
        _ => Vec::new(),
    };
    let empty_conditions = persona
        .routing_rules
        .iter()
        .enumerate()
        .filter(|(_, rule)| rule.conditions.is_empty())
        .map(|(index, _)| {
            Issue::new(
                format!("{path}/routingRules/{index}/conditions"),
                IssueCode::EmptyValue,
                "a routing rule needs at least one condition",
            )
        });
    [
        non_empty(&persona.name, &format!("{path}/name")),
        non_empty(&persona.prompt, &format!("{path}/prompt")),
        rule_issues(&persona.permissions, &format!("{path}/permissions")),
        strategy,
        empty_conditions.collect(),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn model_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    let base = format!("{prefix}/approvedModels");
    let per_model = config
        .approved_models
        .iter()
        .enumerate()
        .flat_map(|(index, model)| {
            let path = format!("{base}/{index}");
            let bad_limit = model
                .limit
                .filter(|limit| limit.context == 0 || limit.input == Some(0))
                .map(|_| {
                    Issue::new(
                        format!("{path}/limit"),
                        IssueCode::InvalidLimit,
                        "context and input limits must be positive",
                    )
                });
            [
                non_empty(&model.provider_id, &format!("{path}/providerId")),
                non_empty(&model.model_id, &format!("{path}/modelId")),
                bad_limit.into_iter().collect(),
            ]
            .into_iter()
            .flatten()
        });
    let keys: Vec<String> = config
        .approved_models
        .iter()
        .map(|model| format!("{}/{}", model.provider_id, model.model_id))
        .collect();
    let repeated = duplicates(keys.iter().map(String::as_str), &base, "modelId");
    per_model
        .chain(repeated)
        .chain(provider_default_issues(config, prefix, &keys))
        .collect()
}

fn provider_default_issues(
    config: &ManagedConfigV2,
    prefix: &str,
    approved: &[String],
) -> Vec<Issue> {
    let base = format!("{prefix}/providerDefaults");
    let unapproved = config
        .provider_defaults
        .iter()
        .enumerate()
        .filter(|(_, entry)| {
            !approved.contains(&format!("{}/{}", entry.provider_id, entry.model_id))
        })
        .map(|(index, _)| {
            Issue::new(
                format!("{base}/{index}/modelId"),
                IssueCode::MissingModel,
                "a provider default must name an approved model",
            )
        });
    let repeated = duplicates(
        config
            .provider_defaults
            .iter()
            .map(|entry| entry.provider_id.as_str()),
        &base,
        "providerId",
    );
    unapproved.chain(repeated).collect()
}

fn tool_surface_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    let commands = format!("{prefix}/commands");
    let servers = format!("{prefix}/mcpServers");
    let skills = format!("{prefix}/managedSkills");
    let empties = config
        .commands
        .iter()
        .enumerate()
        .flat_map(|(index, command)| {
            [
                non_empty(&command.name, &format!("{commands}/{index}/name")),
                non_empty(&command.prompt, &format!("{commands}/{index}/prompt")),
            ]
        })
        .chain(
            config
                .mcp_servers
                .iter()
                .enumerate()
                .flat_map(|(index, server)| {
                    [
                        non_empty(&server.id, &format!("{servers}/{index}/id")),
                        non_empty(&server.name, &format!("{servers}/{index}/name")),
                    ]
                }),
        )
        .chain(
            config
                .managed_skills
                .iter()
                .enumerate()
                .map(|(index, skill)| non_empty(&skill.name, &format!("{skills}/{index}/name"))),
        )
        .flatten();
    let repeated = [
        duplicates(
            config.commands.iter().map(|c| c.name.as_str()),
            &commands,
            "name",
        ),
        duplicates(
            config.mcp_servers.iter().map(|s| s.name.as_str()),
            &servers,
            "name",
        ),
        duplicates(
            config.managed_skills.iter().map(|s| s.name.as_str()),
            &skills,
            "name",
        ),
    ]
    .into_iter()
    .flatten();
    empties.chain(repeated).collect()
}

fn built_in_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    config
        .disabled_native_agents
        .iter()
        .enumerate()
        .filter(|(_, name)| !BUILT_IN_AGENTS.contains(&name.as_str()))
        .map(|(index, name)| {
            Issue::new(
                format!("{prefix}/disabledNativeAgents/{index}"),
                IssueCode::UnknownBuiltInAgent,
                format!("{name} is not a built-in agent"),
            )
        })
        .collect()
}

fn is_enabled_built_in(config: &ManagedConfigV2, name: &str, candidates: &[&str]) -> bool {
    candidates.contains(&name) && !config.disabled_native_agents.iter().any(|d| d == name)
}

fn can_be_default(config: &ManagedConfigV2, name: &str) -> bool {
    config
        .personas
        .iter()
        .any(|persona| persona.name == name && persona.role.can_be_default())
        || is_enabled_built_in(config, name, &BUILT_IN_PRIMARY_AGENTS)
}

fn is_known_agent(config: &ManagedConfigV2, name: &str) -> bool {
    config.personas.iter().any(|persona| persona.name == name)
        || is_enabled_built_in(config, name, &BUILT_IN_AGENTS)
}

fn default_agent_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    config
        .default_agents
        .entries()
        .into_iter()
        .filter_map(|(key, name)| name.map(|name| (key, name)))
        .filter(|(_, name)| !can_be_default(config, name))
        .map(|(key, name)| {
            Issue::new(
                format!("{prefix}/defaultAgents/{key}"),
                IssueCode::UnknownDefaultAgent,
                format!("{name} is not an enabled primary agent"),
            )
        })
        .collect()
}

fn command_agent_issues(config: &ManagedConfigV2, prefix: &str) -> Vec<Issue> {
    config
        .commands
        .iter()
        .enumerate()
        .filter_map(|(index, command)| command.agent.as_deref().map(|agent| (index, agent)))
        .filter(|(_, agent)| !is_known_agent(config, agent))
        .map(|(index, agent)| {
            Issue::new(
                format!("{prefix}/commands/{index}/agent"),
                IssueCode::UnknownAgent,
                format!("{agent} is not an enabled agent"),
            )
        })
        .collect()
}

fn effort_issues(policy: Option<&EffortPolicy>, prefix: &str) -> Vec<Issue> {
    let Some(policy) = policy else {
        return Vec::new();
    };
    let path = format!("{prefix}/effortPolicy/defaultEffort");
    let above_max = policy
        .default_effort
        .level()
        .is_some_and(|level| level > policy.max_effort);
    let auto_forbidden = policy.default_effort == DefaultEffort::Auto && !policy.allow_auto;
    if above_max || auto_forbidden {
        vec![Issue::new(
            path,
            IssueCode::EffortOutOfRange,
            "the default effort is outside the effort policy",
        )]
    } else {
        Vec::new()
    }
}

fn elevated_execution_issues(
    section: Option<&crate::elevated_execution::ElevatedExecution>,
    prefix: &str,
) -> Vec<Issue> {
    let Some(section) = section else {
        return Vec::new();
    };
    let base = format!("{prefix}/elevatedExecution/boundTo");
    let subject =
        (!crate::elevated_execution::is_bound_subject(&section.bound_to.subject)).then(|| {
            Issue::new(
                format!("{base}/subject"),
                IssueCode::InvalidShape,
                "the bound subject must be 1 to 512 characters",
            )
        });
    let thumbprint = section
        .bound_to
        .device_key_thumbprint
        .as_deref()
        .filter(|value| !crate::elevated_execution::is_device_key_thumbprint(value))
        .map(|_| {
            Issue::new(
                format!("{base}/deviceKeyThumbprint"),
                IssueCode::InvalidShape,
                "the device key thumbprint must be 43 base64url characters",
            )
        });
    subject.into_iter().chain(thumbprint).collect()
}
