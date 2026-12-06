use crate::codec::{MAX_SEQUENCE, MAX_TIME_MS};
use crate::error::EidError;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EidStamp {
    time_ms: u64,
    sequence: u16,
}

impl EidStamp {
    pub const fn new(time_ms: u64, sequence: u16) -> Result<Self, EidError> {
        if time_ms > MAX_TIME_MS {
            return Err(EidError::TimeOutOfRange);
        }
        if sequence > MAX_SEQUENCE {
            return Err(EidError::SequenceOutOfRange);
        }
        Ok(Self { time_ms, sequence })
    }

    pub const fn time_ms(&self) -> u64 {
        self.time_ms
    }

    pub const fn sequence(&self) -> u16 {
        self.sequence
    }

    const fn successor(self) -> Self {
        if self.sequence < MAX_SEQUENCE {
            Self {
                time_ms: self.time_ms,
                sequence: self.sequence + 1,
            }
        } else if self.time_ms < MAX_TIME_MS {
            Self {
                time_ms: self.time_ms + 1,
                sequence: 0,
            }
        } else {
            self
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EidClock {
    last: Option<EidStamp>,
}

impl EidClock {
    pub const fn new() -> Self {
        Self { last: None }
    }

    pub const fn starting_at(stamp: EidStamp) -> Self {
        Self { last: Some(stamp) }
    }

    pub const fn last(&self) -> Option<EidStamp> {
        self.last
    }

    pub fn next_stamp(&self, wall_ms: u64) -> EidStamp {
        let wall = wall_ms.min(MAX_TIME_MS);
        match self.last {
            Some(previous) if wall <= previous.time_ms => previous.successor(),
            _ => EidStamp {
                time_ms: wall,
                sequence: 0,
            },
        }
    }

    pub fn issue(&mut self, wall_ms: u64) -> EidStamp {
        let stamp = self.next_stamp(wall_ms);
        self.last = Some(stamp);
        stamp
    }
}
