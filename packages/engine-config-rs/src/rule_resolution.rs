use std::cmp::Reverse;

pub const POLICY_PARITY_FIXTURE: &str = include_str!("../fixtures/policy-resolution.parity.json");
pub const SPECIFICITY_PARITY_FIXTURE: &str =
    include_str!("../fixtures/rule-specificity.parity.json");

const ALLOW: &str = "allow";
const ASK: &str = "ask";
const ASK_ALLOW_SESSION: &str = "ask_allow_session";
const ASK_EVERY_TIME: &str = "ask_every_time";
const DENY: &str = "deny";
const STAR: char = '*';
const QUESTION: char = '?';

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum RuleAction {
    Allow,
    AskAllowSession,
    Ask,
    AskEveryTime,
    Deny,
}

impl RuleAction {
    #[must_use]
    pub fn parse(action: &str) -> Self {
        match action {
            ALLOW => Self::Allow,
            ASK => Self::Ask,
            ASK_EVERY_TIME => Self::AskEveryTime,
            ASK_ALLOW_SESSION => Self::AskAllowSession,
            _ => Self::Deny,
        }
    }

    #[must_use]
    pub const fn offers_session_approval(self) -> bool {
        matches!(self, Self::Ask | Self::AskAllowSession)
    }

    #[must_use]
    pub const fn prompts(self) -> bool {
        matches!(self, Self::Ask | Self::AskAllowSession | Self::AskEveryTime)
    }

    #[must_use]
    pub const fn grants(self) -> bool {
        matches!(self, Self::Allow)
    }

    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Allow => ALLOW,
            Self::AskAllowSession => ASK_ALLOW_SESSION,
            Self::Ask => ASK,
            Self::AskEveryTime => ASK_EVERY_TIME,
            Self::Deny => DENY,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum GlobClass {
    Everything,
    Wildcard,
    Exact,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct GlobSpecificity {
    class: GlobClass,
    literals: usize,
    double_stars: Reverse<usize>,
    stars: Reverse<usize>,
    questions: Reverse<usize>,
}

#[derive(Debug, Clone, Copy, Default)]
struct GlobCounts {
    literals: usize,
    double_stars: usize,
    stars: usize,
    questions: usize,
    star_run: usize,
}

impl GlobCounts {
    fn closed_run(self) -> Self {
        match self.star_run {
            0 => self,
            1 => Self {
                stars: self.stars + 1,
                star_run: 0,
                ..self
            },
            _ => Self {
                double_stars: self.double_stars + 1,
                star_run: 0,
                ..self
            },
        }
    }

    fn with(self, symbol: char) -> Self {
        if symbol == STAR {
            return Self {
                star_run: self.star_run + 1,
                ..self
            };
        }
        let closed = self.closed_run();
        if symbol == QUESTION {
            Self {
                questions: closed.questions + 1,
                ..closed
            }
        } else {
            Self {
                literals: closed.literals + 1,
                ..closed
            }
        }
    }
}

#[must_use]
pub fn glob_specificity(glob: &str) -> GlobSpecificity {
    let counts = glob
        .chars()
        .fold(GlobCounts::default(), GlobCounts::with)
        .closed_run();
    let wildcards = counts.double_stars + counts.stars + counts.questions;
    let class = match (wildcards, counts.literals + counts.questions) {
        (0, _) => GlobClass::Exact,
        (_, 0) => GlobClass::Everything,
        _ => GlobClass::Wildcard,
    };
    GlobSpecificity {
        class,
        literals: counts.literals,
        double_stars: Reverse(counts.double_stars),
        stars: Reverse(counts.stars),
        questions: Reverse(counts.questions),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct RuleSpecificity {
    tool: GlobSpecificity,
    target: GlobSpecificity,
}

#[must_use]
pub fn rule_specificity(permission: &str, pattern: &str) -> RuleSpecificity {
    RuleSpecificity {
        tool: glob_specificity(permission),
        target: glob_specificity(pattern),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct RuleRank {
    specificity: RuleSpecificity,
    action: RuleAction,
}

#[must_use]
pub fn rule_rank(permission: &str, pattern: &str, action: RuleAction) -> RuleRank {
    RuleRank {
        specificity: rule_specificity(permission, pattern),
        action,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MatchedRule<'a> {
    pub permission: &'a str,
    pub pattern: &'a str,
    pub action: RuleAction,
}

#[must_use]
pub fn resolve<'a>(matching: impl IntoIterator<Item = MatchedRule<'a>>) -> Option<RuleAction> {
    matching
        .into_iter()
        .max_by_key(|rule| rule_rank(rule.permission, rule.pattern, rule.action))
        .map(|rule| rule.action)
}
