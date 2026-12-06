#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    Ready,
    Created,
    Reclaimed,
    Usage,
    NotPrivileged,
    RootMissing,
    RootUnsafe,
    Foreign,
    Failed,
    PrivilegesKept,
    RootUnmarked,
}

impl Outcome {
    pub const fn code(self) -> u8 {
        match self {
            Self::Ready | Self::Created | Self::Reclaimed => 0,
            Self::Usage => 2,
            Self::NotPrivileged => 3,
            Self::RootMissing => 4,
            Self::RootUnsafe => 5,
            Self::Foreign => 6,
            Self::Failed => 7,
            Self::PrivilegesKept => 8,
            Self::RootUnmarked => 10,
        }
    }

    pub const fn message(self) -> Option<&'static str> {
        match self {
            Self::Ready | Self::Created | Self::Reclaimed => None,
            Self::Usage => Some("usage: ellmgate-logdir create"),
            Self::NotPrivileged => Some("not installed set-user-ID root"),
            Self::RootMissing => Some("the machine log folder does not exist"),
            Self::RootUnsafe => {
                Some("the machine log folder is not a root-owned folder that only root can write")
            }
            Self::Foreign => Some("this account's log folder belongs to another account"),
            Self::Failed => Some("this account's log folder could not be created"),
            Self::PrivilegesKept => Some("could not drop privileges"),
            Self::RootUnmarked => {
                Some("the machine log folder does not carry the marker the installer writes")
            }
        }
    }
}
