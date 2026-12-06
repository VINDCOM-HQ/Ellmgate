use std::sync::OnceLock;

use anyhow::bail;
use ellmgate_platform_log::LogDest;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum BotMode {
    #[default]
    Off,
    Supervisor,
    Worker,
}

impl BotMode {
    pub fn is_bot(self) -> bool {
        self != Self::Off
    }

    pub fn log_destination(self) -> LogDest {
        if self.is_bot() {
            LogDest::StdoutOnly
        } else {
            LogDest::FileAndStdout
        }
    }
}

static MODE: OnceLock<BotMode> = OnceLock::new();

fn configure_in(cell: &OnceLock<BotMode>, mode: BotMode) -> anyhow::Result<()> {
    let fixed = *cell.get_or_init(|| mode);
    if fixed != mode {
        bail!("the engine mode is already fixed and cannot change while the engine runs")
    }
    Ok(())
}

fn current_in(cell: &OnceLock<BotMode>) -> BotMode {
    *cell.get_or_init(BotMode::default)
}

pub fn configure_bot_mode(mode: BotMode) -> anyhow::Result<()> {
    configure_in(&MODE, mode)
}

pub fn current() -> BotMode {
    current_in(&MODE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_is_not_a_bot_unless_configured() {
        let cell = OnceLock::new();
        assert_eq!(current_in(&cell), BotMode::Off);
        assert!(!current_in(&cell).is_bot());
    }

    #[test]
    fn the_mode_is_fixed_by_the_first_configuration() {
        let cell = OnceLock::new();
        configure_in(&cell, BotMode::Worker).expect("configure");
        assert_eq!(current_in(&cell), BotMode::Worker);
        configure_in(&cell, BotMode::Worker).expect("same mode again");
        assert!(configure_in(&cell, BotMode::Supervisor).is_err());
        assert!(configure_in(&cell, BotMode::Off).is_err());
        assert_eq!(current_in(&cell), BotMode::Worker);
    }

    #[test]
    fn the_mode_cannot_become_a_bot_after_it_was_read() {
        let cell = OnceLock::new();
        assert_eq!(current_in(&cell), BotMode::Off);
        assert!(configure_in(&cell, BotMode::Worker).is_err());
        assert!(!current_in(&cell).is_bot());
    }

    #[test]
    fn both_bot_modes_are_bots() {
        assert!(BotMode::Supervisor.is_bot());
        assert!(BotMode::Worker.is_bot());
    }

    #[test]
    fn bot_modes_log_to_stdout_only() {
        for mode in [BotMode::Supervisor, BotMode::Worker] {
            assert!(matches!(mode.log_destination(), LogDest::StdoutOnly));
        }
        assert!(matches!(
            BotMode::Off.log_destination(),
            LogDest::FileAndStdout
        ));
    }
}
