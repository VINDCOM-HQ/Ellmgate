use std::time::{Duration, Instant};

use super::AppState;

pub const TICK_INTERVAL: Duration = Duration::from_millis(250);

const STALL_AFTER: Duration = Duration::from_secs(40);
const SHOW_ELAPSED_AFTER: Duration = Duration::from_secs(3);

pub fn wait_label(elapsed: Duration) -> String {
    let secs = elapsed.as_secs();
    if secs < 60 {
        format!("{secs}s")
    } else {
        format!("{}m {:02}s", secs / 60, secs % 60)
    }
}

impl AppState {
    pub(crate) fn advance_wait_clock(&mut self, now: Instant) {
        let busy = &self.busy;
        self.busy_since
            .retain(|session_id, _| busy.contains(session_id));
        for session_id in &self.busy {
            self.busy_since.entry(session_id.clone()).or_insert(now);
        }
        let current_busy = self.is_current_busy();
        if !current_busy {
            self.last_activity = None;
        } else if !self.was_busy || self.last_activity.is_none() {
            self.last_activity = Some(now);
        }
        self.was_busy = current_busy;
    }

    pub(crate) fn note_server_activity(&mut self, now: Instant) {
        if self.last_activity.is_some() {
            self.last_activity = Some(now);
        }
    }

    fn current_busy_since(&self) -> Option<Instant> {
        let session_id = &self.transcript.as_ref()?.session_id;
        self.busy.contains(session_id).then_some(())?;
        self.busy_since.get(session_id).copied()
    }

    pub fn busy_elapsed_at(&self, now: Instant) -> Option<Duration> {
        self.current_busy_since()
            .map(|since| now.saturating_duration_since(since))
    }

    pub fn silent_for_at(&self, now: Instant) -> Option<Duration> {
        let silent = now.saturating_duration_since(self.last_activity?);
        (self.is_current_busy() && silent >= STALL_AFTER).then_some(silent)
    }

    pub fn response_stalled(&self) -> bool {
        self.silent_for_at(Instant::now()).is_some()
    }

    pub fn busy_title(&self, spinner: char) -> Option<String> {
        self.busy_title_at(spinner, Instant::now())
    }

    pub fn busy_title_at(&self, spinner: char, now: Instant) -> Option<String> {
        if let Some(silent) = self.silent_for_at(now) {
            return Some(format!(
                " \u{26a0} no response for {} \u{b7} still waiting \u{b7} Esc to cancel ",
                wait_label(silent)
            ));
        }
        if !self.is_current_busy() {
            return None;
        }
        match self.busy_elapsed_at(now) {
            Some(elapsed) if elapsed >= SHOW_ELAPSED_AFTER => {
                Some(format!(" {spinner} thinking… {} ", wait_label(elapsed)))
            }
            _ => Some(format!(" {spinner} thinking… ")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transcript::Transcript;

    fn secs(value: u64) -> Duration {
        Duration::from_secs(value)
    }

    fn view(app: &mut AppState, session_id: &str) {
        app.transcript = Some(Transcript::new(session_id.to_string(), Vec::new()));
    }

    fn busy_app(start: Instant) -> AppState {
        let mut app = AppState::new();
        view(&mut app, "ses_1");
        app.busy.insert(String::from("ses_1"));
        app.advance_wait_clock(start);
        app
    }

    #[test]
    fn labels_read_naturally_under_and_over_a_minute() {
        assert_eq!(wait_label(secs(0)), "0s");
        assert_eq!(wait_label(secs(42)), "42s");
        assert_eq!(wait_label(secs(65)), "1m 05s");
        assert_eq!(wait_label(secs(600)), "10m 00s");
    }

    #[test]
    fn an_idle_session_has_no_busy_title() {
        let app = AppState::new();
        assert_eq!(app.busy_title_at('⠋', Instant::now()), None);
    }

    #[test]
    fn a_short_wait_shows_only_the_spinner() {
        let start = Instant::now();
        let app = busy_app(start);
        assert_eq!(
            app.busy_title_at('⠋', start + secs(1)).as_deref(),
            Some(" ⠋ thinking… ")
        );
    }

    #[test]
    fn elapsed_time_comes_from_the_clock_not_from_how_many_ticks_ran() {
        let start = Instant::now();
        let mut app = busy_app(start);
        app.note_server_activity(start + secs(10));
        app.advance_wait_clock(start + secs(12));
        assert_eq!(
            app.busy_title_at('⠋', start + secs(12)).as_deref(),
            Some(" ⠋ thinking… 12s ")
        );
    }

    #[test]
    fn a_silent_turn_says_how_long_nothing_has_arrived_without_blaming_the_gateway() {
        let start = Instant::now();
        let app = busy_app(start);
        let title = app.busy_title_at('⠋', start + secs(65)).expect("busy");
        assert!(title.contains("no response for 1m 05s"), "{title}");
        assert!(title.contains("Esc to cancel"), "{title}");
        assert!(!title.contains("unreachable"), "{title}");
    }

    #[test]
    fn server_activity_postpones_the_stall_warning() {
        let start = Instant::now();
        let mut app = busy_app(start);
        app.note_server_activity(start + secs(50));
        assert_eq!(app.silent_for_at(start + secs(60)), None);
        assert_eq!(app.silent_for_at(start + secs(95)), Some(secs(45)));
    }

    #[test]
    fn each_session_keeps_its_own_clock_when_switching_between_them() {
        let start = Instant::now();
        let mut app = busy_app(start);
        app.busy.insert(String::from("ses_2"));
        app.advance_wait_clock(start + secs(20));
        view(&mut app, "ses_2");
        app.advance_wait_clock(start + secs(30));
        assert_eq!(app.busy_elapsed_at(start + secs(30)), Some(secs(10)));
        view(&mut app, "ses_1");
        app.advance_wait_clock(start + secs(40));
        assert_eq!(app.busy_elapsed_at(start + secs(40)), Some(secs(40)));
    }

    #[test]
    fn finishing_the_turn_clears_the_clock() {
        let start = Instant::now();
        let mut app = busy_app(start);
        app.busy.clear();
        app.advance_wait_clock(start + secs(65));
        assert_eq!(app.silent_for_at(start + secs(65)), None);
        assert_eq!(app.busy_title_at('⠋', start + secs(65)), None);
        assert_eq!(app.busy_elapsed_at(start + secs(65)), None);
    }
}
