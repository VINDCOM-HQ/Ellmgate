use super::*;

pub(crate) fn is_image_path(path: &str) -> bool {
    if path.contains("://") {
        return false;
    }
    let lower = path.to_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"]
        .iter()
        .any(|ext| lower.ends_with(ext))
        && (path.contains('/') || path.contains('\\'))
}

pub(crate) fn is_sensitive_path(path: &str) -> bool {
    let lower = path.to_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or(&lower);
    name.starts_with(".env")
        || name.contains("secret")
        || name.contains("credential")
        || name.contains("password")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name.contains("_token")
        || name.contains("id_rsa")
}

pub(crate) fn parse_file_mentions(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut mentions: Vec<String> = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '@' {
            let boundary_ok = index == 0 || {
                let prev = chars[index - 1];
                !prev.is_alphanumeric() && prev != '_' && prev != '`'
            };
            if boundary_ok {
                let mut cursor = index + 1;
                let mut name = String::new();
                while cursor < chars.len() {
                    let ch = chars[cursor];
                    if ch.is_whitespace() || ch == '`' || ch == ',' {
                        break;
                    }
                    name.push(ch);
                    cursor += 1;
                }
                while name.ends_with('.') {
                    name.pop();
                }
                if !name.is_empty() && !mentions.contains(&name) {
                    mentions.push(name);
                }
                index = cursor;
                continue;
            }
        }
        index += 1;
    }
    mentions
}

fn active_at_query(composer: &TextArea) -> Option<String> {
    let (row, col) = composer.cursor();
    let line = composer.lines().get(row)?;
    let prefix: String = line.chars().take(col).collect();
    let token: String = prefix
        .chars()
        .rev()
        .take_while(|c| !c.is_whitespace())
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    token.strip_prefix('@').map(|rest| rest.to_string())
}

fn is_line_range(spec: &str) -> bool {
    match spec.split_once('-') {
        Some((start, end)) => {
            !start.is_empty()
                && start.chars().all(|c| c.is_ascii_digit())
                && end.chars().all(|c| c.is_ascii_digit())
        }
        None => !spec.is_empty() && spec.chars().all(|c| c.is_ascii_digit()),
    }
}

pub(crate) fn split_line_range(query: &str) -> (String, Option<String>) {
    if let Some(idx) = query.find('#')
        && is_line_range(&query[idx + 1..])
    {
        return (query[..idx].to_string(), Some(query[idx..].to_string()));
    }
    (query.to_string(), None)
}

fn active_slash_query(composer: &TextArea) -> Option<String> {
    let (row, col) = composer.cursor();
    let line = composer.lines().get(row)?;
    if !line.starts_with('/') {
        return None;
    }
    let word: String = line
        .chars()
        .skip(1)
        .take_while(|c| !c.is_whitespace())
        .collect();
    if col <= 1 + word.chars().count() {
        Some(word)
    } else {
        None
    }
}

impl AppState {
    pub(crate) fn file_popup_active(&self) -> bool {
        self.file_query.is_some() && !self.at_items().is_empty()
    }

    pub fn at_items(&self) -> Vec<String> {
        let mut items: Vec<String> = self
            .at_agents
            .iter()
            .map(|name| format!("@{name}"))
            .collect();
        items.extend(self.at_resources.iter().cloned());
        items.extend(self.file_matches.iter().cloned());
        items
    }

    pub(crate) fn rank_file_matches(&self, query: &str, matches: &mut [String]) {
        let lower_query = query.rsplit('/').next().unwrap_or(query).to_lowercase();
        matches.sort_by_cached_key(|path| {
            let base = path.rsplit('/').next().unwrap_or(path).to_lowercase();
            let prefix = u8::from(!base.starts_with(&lower_query));
            let frecency = self.file_frecency.get(path).copied().unwrap_or(0);
            (prefix, std::cmp::Reverse(frecency))
        });
    }

    pub(crate) fn bump_frecency(&mut self, path: &str) {
        self.frecency_counter = self.frecency_counter.saturating_add(1);
        self.file_frecency
            .insert(path.to_string(), self.frecency_counter);
    }

    pub(crate) fn drill_into_directory(&mut self) -> bool {
        let items = self.at_items();
        let Some(item) = items.get(self.file_selected).cloned() else {
            return false;
        };
        if item.starts_with('@') || !item.ends_with('/') {
            return false;
        }
        let query_len = self
            .file_query
            .as_ref()
            .map(|q| q.chars().count())
            .unwrap_or(0);
        for _ in 0..query_len {
            self.composer.delete_char();
        }
        self.composer.insert_str(&item);
        true
    }

    pub(crate) fn insert_file_path(&mut self) {
        let items = self.at_items();
        let Some(item) = items.get(self.file_selected).cloned() else {
            return;
        };
        let query_len = self
            .file_query
            .as_ref()
            .map(|q| q.chars().count())
            .unwrap_or(0);
        for _ in 0..(query_len + 1) {
            self.composer.delete_char();
        }
        let suffix = if item.starts_with('@') || item.ends_with('/') {
            String::new()
        } else {
            self.at_line_range.clone().unwrap_or_default()
        };
        let inserted = if item.starts_with('@') {
            item.clone()
        } else {
            format!("@{item}")
        };
        self.composer.insert_str(format!("{inserted}{suffix} "));
        if !item.starts_with('@') {
            if is_sensitive_path(&item) {
                self.toast("⚠ attaching a sensitive file (secret/key/env)");
            }
            self.bump_frecency(&item);
        }
        self.file_query = None;
        self.file_matches.clear();
        self.at_agents.clear();
        self.at_resources.clear();
        self.at_line_range = None;
        self.file_selected = 0;
    }

    pub(crate) fn refresh_file_query(&mut self) -> Option<Effect> {
        let query = active_at_query(&self.composer);
        if query != self.file_query {
            self.file_query = query.clone();
            self.file_selected = 0;
            match query {
                Some(q) => {
                    let (path_query, range) = split_line_range(&q);
                    self.at_line_range = range;
                    let lower = path_query.to_lowercase();
                    self.at_agents = self
                        .agents
                        .iter()
                        .filter(|agent| {
                            agent.hidden != Some(true)
                                && agent.name.to_lowercase().starts_with(&lower)
                        })
                        .map(|agent| agent.name.clone())
                        .take(6)
                        .collect();
                    self.at_resources = self
                        .resources
                        .iter()
                        .filter(|resource| resource.to_lowercase().contains(&lower))
                        .take(6)
                        .cloned()
                        .collect();
                    return Some(Effect::FindFiles { query: path_query });
                }
                None => {
                    self.file_matches.clear();
                    self.at_agents.clear();
                    self.at_resources.clear();
                    self.at_line_range = None;
                }
            }
        }
        None
    }

    pub(crate) fn slash_popup_active(&self) -> bool {
        self.slash_query.is_some() && !self.slash_matches.is_empty()
    }

    pub(crate) fn refresh_slash_query(&mut self) {
        let query = active_slash_query(&self.composer);
        if query != self.slash_query {
            self.slash_query = query.clone();
            self.slash_selected = 0;
            match query {
                Some(q) => {
                    let lower = q.to_lowercase();
                    let mut matches: Vec<(String, String, String)> = crate::commands::COMMANDS
                        .iter()
                        .filter(|spec| {
                            spec.slash.starts_with(&lower) && self.command_visible(spec.slash)
                        })
                        .map(|spec| {
                            (
                                spec.slash.to_string(),
                                spec.slash.to_string(),
                                spec.title.to_string(),
                            )
                        })
                        .collect();
                    for command in &self.server_commands {
                        if command.source == Some(SlashCommandSource::Skill) {
                            continue;
                        }
                        if command.name.to_lowercase().starts_with(&lower)
                            && !matches.iter().any(|(id, _, _)| id == &command.name)
                        {
                            let suffix = match command.source {
                                Some(SlashCommandSource::Mcp) => ":mcp",
                                Some(SlashCommandSource::Plugin) => ":plugin",
                                _ => "",
                            };
                            let usage = super::command_usage::argument_usage(&command.hints);
                            let display = format!("{}{suffix}{usage}", command.name);
                            let label = command.description.clone().unwrap_or_default();
                            matches.push((command.name.clone(), display, label));
                        }
                    }
                    self.slash_matches = matches;
                }
                None => self.slash_matches.clear(),
            }
        }
    }

    pub(crate) fn insert_slash_command(&mut self) {
        let Some((id, _, _)) = self.slash_matches.get(self.slash_selected).cloned() else {
            return;
        };
        let query_len = self
            .slash_query
            .as_ref()
            .map(|q| q.chars().count())
            .unwrap_or(0);
        for _ in 0..query_len {
            self.composer.delete_char();
        }
        self.composer.insert_str(format!("{id} "));
        self.slash_query = None;
        self.slash_matches.clear();
        self.slash_selected = 0;
    }

    pub(crate) fn refresh_completions(&mut self) -> Option<Effect> {
        self.refresh_slash_query();
        if self.slash_query.is_some() {
            self.file_query = None;
            self.file_matches.clear();
            self.at_agents.clear();
            self.at_resources.clear();
            None
        } else {
            self.refresh_file_query()
        }
    }
}
