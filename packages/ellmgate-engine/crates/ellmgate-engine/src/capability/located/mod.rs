use super::{Analysis, Dialect};
use crate::capability::words::Word;

pub(in crate::capability) mod changes;
pub(in crate::capability) mod feeds;
pub(in crate::capability) mod grammar;
pub(in crate::capability) mod mentions;
pub(in crate::capability) mod script_folder;
pub(in crate::capability) mod zones;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Spelled {
    pub text: String,
    pub dynamic: bool,
    pub quoted: bool,
    pub glob: bool,
}

impl Spelled {
    pub(in crate::capability) fn of(word: &Word) -> Self {
        Self {
            text: word.text.clone(),
            dynamic: word.dynamic,
            quoted: word.quoted,
            glob: !word.quoted && (word.split || word.text.contains(['*', '?', '[', '{'])),
        }
    }

    pub(crate) fn plain(text: &str) -> Self {
        Self {
            text: text.to_string(),
            dynamic: false,
            quoted: false,
            glob: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Hop {
    To(Spelled),
    Maybe(Spelled),
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Reach {
    Write,
    Remove,
    Fill,
    Link,
    Into,
    Dest {
        fill: bool,
        into: bool,
        sources: Vec<Spelled>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Located {
    pub word: Spelled,
    pub reach: Reach,
    pub cwd: Vec<Hop>,
    pub dialect: Option<Dialect>,
    pub ordinal: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Zone {
    pub word: Spelled,
    pub cwd: Vec<Hop>,
    pub ordinal: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Locations {
    pub located: Vec<Located>,
    pub hops: Vec<Hop>,
    pub persistence: bool,
    pub unresolved: bool,
    pub moved: bool,
    pub outside: bool,
    pub staged_launch: bool,
    pub hidden: bool,
    pub opaque_args: Vec<Spelled>,
    pub code: Vec<String>,
    pub transport: Vec<String>,
    pub quiet: Vec<String>,
    pub mentions: Vec<Mention>,
    pub forced: bool,
    pub config_env: bool,
    pub ordinal: usize,
    pub zones: Vec<Zone>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Mention {
    pub word: Spelled,
    pub quiet: bool,
    pub cwd: Vec<Hop>,
    pub kind: MentionKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MentionKind {
    Plain,
    Broad,
    Socket,
}

const MAX_LOCATED: usize = 512;
const MAX_MENTIONS: usize = 8192;

impl Locations {
    pub(crate) fn absorb(&mut self, other: Locations) {
        let prefix = if self.moved {
            vec![Hop::Unknown]
        } else {
            Vec::new()
        };
        let base = self.ordinal;
        self.absorb_zones(other.zones, &prefix, base);
        self.ordinal = self.ordinal.max(base + other.ordinal + 1);
        for mut located in other.located {
            located.ordinal += base;
            if self.located.len() >= MAX_LOCATED {
                self.unresolved = true;
                break;
            }
            located.cwd = prefix.iter().cloned().chain(located.cwd).collect();
            self.located.push(located);
        }
        if other.moved {
            self.hops.push(Hop::Unknown);
            self.moved = true;
            self.outside = true;
            self.hidden = true;
        }
        self.hidden |= other.hidden;
        let room = MAX_LOCATED.saturating_sub(self.code.len());
        self.code.extend(other.code.into_iter().take(room));
        let room = MAX_LOCATED.saturating_sub(self.transport.len());
        self.transport
            .extend(other.transport.into_iter().take(room));
        let room = MAX_LOCATED.saturating_sub(self.quiet.len());
        self.quiet.extend(other.quiet.into_iter().take(room));
        self.forced |= other.forced;
        self.config_env |= other.config_env;
        let room = MAX_MENTIONS.saturating_sub(self.mentions.len());
        self.forced |= other.mentions.len() > room;
        self.mentions
            .extend(other.mentions.into_iter().take(room).map(|mut mention| {
                mention.cwd = prefix.iter().cloned().chain(mention.cwd).collect();
                mention
            }));
        self.persistence |= other.persistence;
        self.unresolved |= other.unresolved;
        self.outside |= other.outside;
        self.staged_launch |= other.staged_launch;
        let room = MAX_LOCATED.saturating_sub(self.opaque_args.len());
        self.opaque_args
            .extend(other.opaque_args.into_iter().take(room));
    }

    pub(crate) fn adopt(&mut self, located: Vec<Located>) {
        let room = MAX_LOCATED.saturating_sub(self.located.len());
        let ordinal = self.ordinal;
        self.located
            .extend(located.into_iter().take(room).map(|mut located| {
                located.ordinal = ordinal;
                located
            }));
    }

    fn absorb_zones(&mut self, zones: Vec<Zone>, prefix: &[Hop], base: usize) {
        for mut zone in zones {
            zone.cwd = prefix.iter().cloned().chain(zone.cwd).collect();
            zone.ordinal += base;
            self.zones.push(zone);
        }
    }

    pub(crate) fn stamp(&mut self, dialect: Dialect) {
        for located in &mut self.located {
            located.dialect.get_or_insert(dialect);
        }
    }
}

impl Analysis {
    pub(crate) fn locate(&mut self, word: Spelled, reach: Reach) {
        if self.locations.located.len() >= MAX_LOCATED {
            self.locations.unresolved = true;
            return;
        }
        let cwd = self.locations.hops.clone();
        self.locations.located.push(Located {
            word,
            reach,
            cwd,
            dialect: None,
            ordinal: self.locations.ordinal,
        });
    }

    pub(in crate::capability) fn locate_word(&mut self, word: &Word, reach: Reach) {
        if !word.text.is_empty() || word.dynamic {
            self.locate(Spelled::of(word), reach);
        }
    }

    pub(crate) fn move_to(&mut self, hop: Hop) {
        self.locations.moved = true;
        self.locations.outside |= hop == Hop::Unknown;
        self.locations.hops.push(hop);
    }

    pub(in crate::capability) fn opaque_arguments(&mut self, args: &[Word]) {
        let room = MAX_LOCATED.saturating_sub(self.locations.opaque_args.len());
        self.locations
            .opaque_args
            .extend(args.iter().take(room).map(Spelled::of));
    }

    pub(crate) fn installs_persistence(&mut self) {
        self.locations.persistence = true;
    }

    pub(crate) fn write_listed(&mut self) {
        if self.listing_feed.is_empty() {
            self.write_unknown();
        } else {
            self.writes_placed();
            self.fill_listed();
        }
    }

    pub(crate) fn fill_listed(&mut self) {
        for root in self.listing_feed.clone() {
            self.locate(root, Reach::Fill);
        }
    }

    pub(crate) fn writes_placed(&mut self) {
        self.add_with_target(crate::capability::Capability::FileWrite, false, true);
    }

    pub(crate) fn write_into_cwd(&mut self) {
        self.add_with_target(crate::capability::Capability::FileWrite, false, true);
        self.unknown_write = true;
        self.locate(Spelled::plain("."), Reach::Into);
    }

    pub(crate) fn outside_grammar(&mut self) {
        self.locations.outside = true;
    }

    pub(crate) fn launches_staged_check(&mut self) {
        self.locations.staged_launch = true;
    }

    pub(crate) fn hides_writes(&mut self) {
        self.locations.outside = true;
        self.locations.hidden = true;
    }

    pub(crate) fn transported(&mut self, text: &str, quiet: &[String]) {
        if self.locations.transport.len() < MAX_LOCATED {
            self.locations.transport.push(text.to_string());
        }
        let room = MAX_LOCATED.saturating_sub(self.locations.quiet.len());
        self.locations
            .quiet
            .extend(quiet.iter().take(room).cloned());
    }

    pub(crate) fn next_command(&mut self) {
        self.locations.ordinal += 1;
    }

    pub(crate) fn link_zone(&mut self, word: Spelled) {
        if self.locations.zones.len() >= MAX_LOCATED {
            self.locations.forced = true;
            return;
        }
        let cwd = self.locations.hops.clone();
        let ordinal = self.locations.ordinal;
        self.locations.zones.push(Zone { word, cwd, ordinal });
    }

    pub(crate) fn config_changed(&mut self) {
        self.locations.config_env = true;
    }

    pub(crate) fn exhausted(&mut self) {
        self.locations.forced = true;
        self.locations.outside = true;
    }

    pub(crate) fn mention(&mut self, word: Spelled, quiet: bool) {
        self.mention_as(word, quiet, MentionKind::Plain);
    }

    pub(crate) fn mention_as(&mut self, word: Spelled, quiet: bool, kind: MentionKind) {
        if self.locations.mentions.len() >= MAX_MENTIONS {
            self.locations.forced = true;
            return;
        }
        let cwd = self.locations.hops.clone();
        self.locations.mentions.push(Mention {
            word,
            quiet,
            cwd,
            kind,
        });
    }

    pub(crate) fn run_code(&mut self, text: &str) {
        if self.locations.code.len() < MAX_LOCATED && !text.is_empty() {
            self.locations.code.push(text.to_string());
        }
    }

    pub(crate) fn record_extraction(&mut self) {
        self.add_with_target(crate::capability::Capability::FileWrite, false, true);
        self.unknown_write = true;
    }

    pub(crate) fn target_unresolved(&mut self) {
        self.locations.outside = true;
        self.locations.unresolved = true;
        self.locations.hidden = true;
    }
}
