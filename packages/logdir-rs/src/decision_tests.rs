use std::cell::RefCell;
use std::collections::{BTreeMap, VecDeque};

use super::*;

const CALLER: Caller = Caller {
    uid: 1000,
    gid: 1000,
};
const OTHER_UID: u32 = 1001;

#[derive(Clone, Debug, Eq, PartialEq)]
enum Call {
    Inspect(String),
    Create(String),
    HandOver(String, Caller),
    Discard(String),
}

#[derive(Default)]
struct FakeRoot {
    entries: RefCell<BTreeMap<String, Entry>>,
    planted_on_create: RefCell<VecDeque<Entry>>,
    create_error: Option<io::ErrorKind>,
    hand_over_error: Option<io::ErrorKind>,
    concurrent_hand_over: Option<u32>,
    inspect_error: Option<io::ErrorKind>,
    calls: RefCell<Vec<Call>>,
}

impl FakeRoot {
    fn with(name: &str, entry: Entry) -> Self {
        let root = Self::default();
        root.entries.borrow_mut().insert(name.to_owned(), entry);
        root
    }

    fn calls(&self) -> Vec<Call> {
        self.calls.borrow().clone()
    }

    fn entry(&self, name: &str) -> Option<Entry> {
        self.entries.borrow().get(name).copied()
    }
}

impl LogRoot for FakeRoot {
    fn inspect(&self, name: &str) -> io::Result<Entry> {
        self.calls.borrow_mut().push(Call::Inspect(name.to_owned()));
        if let Some(kind) = self.inspect_error {
            return Err(kind.into());
        }
        Ok(self.entry(name).unwrap_or(Entry::Missing))
    }

    fn create(&self, name: &str) -> io::Result<()> {
        self.calls.borrow_mut().push(Call::Create(name.to_owned()));
        if let Some(planted) = self.planted_on_create.borrow_mut().pop_front() {
            self.entries.borrow_mut().insert(name.to_owned(), planted);
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        if let Some(kind) = self.create_error {
            return Err(kind.into());
        }
        self.entries.borrow_mut().insert(
            name.to_owned(),
            Entry::Directory {
                owner: 0,
                mode: 0o40700,
            },
        );
        Ok(())
    }

    fn hand_over(&self, name: &str, caller: Caller) -> io::Result<()> {
        self.calls
            .borrow_mut()
            .push(Call::HandOver(name.to_owned(), caller));
        if let Some(mode) = self.concurrent_hand_over {
            self.entries.borrow_mut().insert(
                name.to_owned(),
                Entry::Directory {
                    owner: caller.uid,
                    mode,
                },
            );
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if let Some(kind) = self.hand_over_error {
            return Err(kind.into());
        }
        self.entries.borrow_mut().insert(
            name.to_owned(),
            Entry::Directory {
                owner: caller.uid,
                mode: 0o40700,
            },
        );
        Ok(())
    }

    fn discard(&self, name: &str) -> io::Result<()> {
        self.calls.borrow_mut().push(Call::Discard(name.to_owned()));
        self.entries.borrow_mut().remove(name);
        Ok(())
    }
}

fn own() -> String {
    CALLER.uid.to_string()
}

#[test]
fn the_folder_is_named_after_the_real_uid_only() {
    assert_eq!(CALLER.folder_name(), "1000");
    assert_eq!(Caller { uid: 0, gid: 0 }.folder_name(), "0");
}

#[test]
fn a_missing_folder_is_created_and_handed_to_the_caller() {
    let root = FakeRoot::default();
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Created);
    assert_eq!(
        root.calls(),
        vec![
            Call::Inspect(own()),
            Call::Create(own()),
            Call::HandOver(own(), CALLER),
        ]
    );
    assert_eq!(
        root.entry(&own()),
        Some(Entry::Directory {
            owner: CALLER.uid,
            mode: 0o40700
        })
    );
}

#[test]
fn the_callers_existing_folder_is_left_alone() {
    let root = FakeRoot::with(
        &own(),
        Entry::Directory {
            owner: CALLER.uid,
            mode: 0o40700,
        },
    );
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Ready);
    assert_eq!(root.calls(), vec![Call::Inspect(own())]);
}

#[test]
fn a_folder_another_account_owns_is_refused_and_never_touched() {
    let root = FakeRoot::with(
        &own(),
        Entry::Directory {
            owner: OTHER_UID,
            mode: 0o40700,
        },
    );
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Foreign);
    assert_eq!(root.calls(), vec![Call::Inspect(own())]);
    assert_eq!(
        root.entry(&own()),
        Some(Entry::Directory {
            owner: OTHER_UID,
            mode: 0o40700
        })
    );
}

#[test]
fn a_link_or_file_in_place_of_the_folder_is_refused_and_never_touched() {
    let root = FakeRoot::with(&own(), Entry::Other);
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Foreign);
    assert_eq!(root.calls(), vec![Call::Inspect(own())]);
}

#[test]
fn a_root_owned_folder_left_by_an_interrupted_run_is_handed_over() {
    let root = FakeRoot::with(
        &own(),
        Entry::Directory {
            owner: 0,
            mode: 0o40700,
        },
    );
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Reclaimed);
    assert_eq!(
        root.calls(),
        vec![Call::Inspect(own()), Call::HandOver(own(), CALLER)]
    );
}

#[test]
fn root_calling_gets_its_own_root_owned_folder_unchanged() {
    let caller = Caller { uid: 0, gid: 0 };
    let root = FakeRoot::with(
        "0",
        Entry::Directory {
            owner: 0,
            mode: 0o40700,
        },
    );
    assert_eq!(ensure_own_folder(&root, caller), Outcome::Ready);
    assert_eq!(root.calls(), vec![Call::Inspect(String::from("0"))]);
}

#[test]
fn a_create_failure_is_reported_without_a_hand_over() {
    let root = FakeRoot {
        create_error: Some(io::ErrorKind::PermissionDenied),
        ..FakeRoot::default()
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Failed);
    assert_eq!(
        root.calls(),
        vec![Call::Inspect(own()), Call::Create(own())]
    );
}

#[test]
fn a_failed_hand_over_removes_the_new_folder() {
    let root = FakeRoot {
        hand_over_error: Some(io::ErrorKind::PermissionDenied),
        ..FakeRoot::default()
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Failed);
    assert_eq!(
        root.calls(),
        vec![
            Call::Inspect(own()),
            Call::Create(own()),
            Call::HandOver(own(), CALLER),
            Call::Inspect(own()),
            Call::Discard(own()),
        ]
    );
    assert_eq!(root.entry(&own()), None);
}

#[test]
fn a_folder_another_run_handed_to_the_caller_meanwhile_is_kept() {
    let root = FakeRoot {
        concurrent_hand_over: Some(0o40700),
        ..FakeRoot::default()
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Ready);
    assert!(!root.calls().contains(&Call::Discard(own())));
    assert_eq!(
        root.entry(&own()),
        Some(Entry::Directory {
            owner: CALLER.uid,
            mode: 0o40700
        })
    );
}

#[test]
fn a_leftover_another_run_handed_to_the_caller_meanwhile_is_accepted() {
    let root = FakeRoot {
        concurrent_hand_over: Some(0o40700),
        ..FakeRoot::with(
            &own(),
            Entry::Directory {
                owner: 0,
                mode: 0o40700,
            },
        )
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Ready);
    assert!(!root.calls().contains(&Call::Discard(own())));
}

#[test]
fn a_leftover_that_could_not_be_handed_over_still_fails() {
    let root = FakeRoot {
        hand_over_error: Some(io::ErrorKind::PermissionDenied),
        ..FakeRoot::with(
            &own(),
            Entry::Directory {
                owner: 0,
                mode: 0o40700,
            },
        )
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Failed);
    assert!(!root.calls().contains(&Call::Discard(own())));
}

#[test]
fn a_concurrently_handed_folder_that_is_not_private_is_removed() {
    let root = FakeRoot {
        concurrent_hand_over: Some(0o40755),
        ..FakeRoot::default()
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Failed);
    assert!(root.calls().contains(&Call::Discard(own())));
}

#[test]
fn a_folder_planted_between_inspect_and_create_is_judged_again() {
    let root = FakeRoot::default();
    root.planted_on_create
        .borrow_mut()
        .push_back(Entry::Directory {
            owner: OTHER_UID,
            mode: 0o40700,
        });
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Foreign);
    assert_eq!(
        root.calls(),
        vec![
            Call::Inspect(own()),
            Call::Create(own()),
            Call::Inspect(own())
        ]
    );
}

#[test]
fn the_callers_folder_created_concurrently_is_accepted() {
    let root = FakeRoot::default();
    root.planted_on_create
        .borrow_mut()
        .push_back(Entry::Directory {
            owner: CALLER.uid,
            mode: 0o40700,
        });
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Ready);
}

#[test]
fn an_unreadable_root_fails_without_creating_anything() {
    let root = FakeRoot {
        inspect_error: Some(io::ErrorKind::PermissionDenied),
        ..FakeRoot::default()
    };
    assert_eq!(ensure_own_folder(&root, CALLER), Outcome::Failed);
    assert_eq!(root.calls(), vec![Call::Inspect(own())]);
}

#[test]
fn only_the_single_create_verb_is_accepted() {
    let accepted = [OsString::from("create")];
    assert!(is_create_request(&accepted));
    for refused in [
        vec![],
        vec![OsString::from("create"), OsString::from("1001")],
        vec![OsString::from("/var/log/ellmgate")],
        vec![OsString::from("--help")],
        vec![OsString::from("CREATE")],
        vec![OsString::from("1001")],
    ] {
        assert!(!is_create_request(&refused), "{refused:?}");
    }
}

#[test]
fn the_root_path_must_be_root_owned_and_the_root_writable_only_by_root() {
    let folder = |owner, mode| Node { owner, mode };
    let accepted = [folder(0, 0o40755), folder(0, 0o40775), folder(0, 0o40755)];
    assert_eq!(check_root_path(&accepted), Ok(()));
    for refused in [
        vec![],
        vec![folder(0, 0o40755), folder(1000, 0o40755)],
        vec![folder(1000, 0o40755), folder(0, 0o40755)],
        vec![folder(0, 0o40755), folder(0, 0o41733)],
        vec![folder(0, 0o40755), folder(0, 0o40775)],
        vec![folder(0, 0o40755), folder(0, 0o40757)],
    ] {
        assert_eq!(
            check_root_path(&refused),
            Err(Outcome::RootUnsafe),
            "{refused:?}"
        );
    }
}

#[test]
fn exit_codes_are_stable() {
    let expected = [
        (Outcome::Ready, 0),
        (Outcome::Created, 0),
        (Outcome::Reclaimed, 0),
        (Outcome::Usage, 2),
        (Outcome::NotPrivileged, 3),
        (Outcome::RootMissing, 4),
        (Outcome::RootUnsafe, 5),
        (Outcome::Foreign, 6),
        (Outcome::Failed, 7),
        (Outcome::PrivilegesKept, 8),
        (Outcome::RootUnmarked, 10),
    ];
    for (outcome, code) in expected {
        assert_eq!(outcome.code(), code, "{outcome:?}");
        assert_eq!(outcome.message().is_none(), code == 0, "{outcome:?}");
    }
}

fn marker() -> Marker {
    Marker {
        owner: 0,
        mode: 0o100644,
        regular: true,
        content: MARKER_CONTENT.to_vec(),
    }
}

#[test]
fn the_root_must_carry_the_installers_marker() {
    assert_eq!(check_marker(Some(&marker())), Ok(()));
    assert_eq!(
        check_marker(Some(&Marker {
            mode: 0o100400,
            ..marker()
        })),
        Ok(())
    );
    assert_eq!(check_marker(None), Err(Outcome::RootUnmarked));
}

#[test]
fn a_marker_anyone_but_root_could_have_written_is_refused() {
    for refused in [
        Marker {
            owner: 1000,
            ..marker()
        },
        Marker {
            mode: 0o100664,
            ..marker()
        },
        Marker {
            mode: 0o100646,
            ..marker()
        },
        Marker {
            regular: false,
            content: Vec::new(),
            ..marker()
        },
        Marker {
            content: b"ellmgate-machine-logs:v1".to_vec(),
            ..marker()
        },
        Marker {
            content: b"ellmgate-machine-logs:v1\nextra".to_vec(),
            ..marker()
        },
        Marker {
            content: Vec::new(),
            ..marker()
        },
    ] {
        assert_eq!(
            check_marker(Some(&refused)),
            Err(Outcome::RootUnsafe),
            "{refused:?}"
        );
    }
}

#[test]
fn the_marker_is_the_file_the_installers_write() {
    assert_eq!(MARKER_NAME, ".ellmgate-machine-logs");
    assert_eq!(MARKER_CONTENT, b"ellmgate-machine-logs:v1\n");
}
