use super::*;

fn env(name: &str) -> Option<String> {
    match name {
        "USERPROFILE" => Some(String::from(r"C:\Users\u")),
        "APPDATA" => Some(String::from(r"C:\Users\u\AppData\Roaming")),
        "LOCALAPPDATA" => Some(String::from(r"C:\Users\u\AppData\Local")),
        "ProgramFiles" => Some(String::from(r"C:\Program Files")),
        "ProgramFiles(x86)" => Some(String::from(r"C:\Program Files (x86)")),
        "SystemRoot" => Some(String::from(r"C:\Windows")),
        _ => None,
    }
}

fn protected() -> Vec<Protected> {
    protected_folders(
        &Locations {
            provisioned: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed"),
            scratch: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws-1"),
            machine_managed: Some(Path::new(r"C:\ProgramData\Ellmgate")),
            engine_program: Some(Path::new(
                r"C:\Users\u\AppData\Local\Programs\Ellmgate\ellmgate-engine.exe",
            )),
            sandbox_helper: Some(Path::new(
                r"C:\Users\u\AppData\Local\Programs\Ellmgate\ellmgate-sandbox.exe",
            )),
            built_in: &[],
        },
        &env,
    )
}

fn check(root: &str) -> Result<(), String> {
    refuse_covering_roots(&[root.to_string()], &protected())
}

#[test]
fn drive_roots_and_share_roots_are_refused() {
    for root in [
        r"C:\",
        "C:",
        "c:/",
        r"\\?\D:\",
        r"\\server\share",
        r"\\server\share\",
    ] {
        assert!(is_drive_root(root), "{root}");
        let error = check(root).expect_err(root);
        assert!(error.contains("a whole drive"), "{error}");
    }
    assert!(!is_drive_root(r"\\server\share\project"));
    assert!(!is_drive_root(r"D:\work"));
}

#[test]
fn the_known_user_and_system_folders_and_their_ancestors_are_refused() {
    for (root, what) in [
        (r"C:\Users\u", "user profile"),
        (r"c:\users\U\", "user profile"),
        (r"C:\Users", "user profile"),
        (r"C:\Users\u\AppData", "roaming application data"),
        (r"C:\Users\u\AppData\Roaming", "roaming application data"),
        (r"C:\Users\u\AppData\Local", "local application data"),
        (r"C:\Program Files", "Program Files"),
        (r"C:\Program Files (x86)", "Program Files"),
        (r"C:\Windows", "Windows folder"),
    ] {
        let error = check(root).expect_err(root);
        assert!(error.contains(what), "{root}: {error}");
    }
}

#[test]
fn folders_that_cover_the_managed_configuration_or_the_programs_are_refused() {
    for (root, what) in [
        (
            r"C:\Users\u\AppData\Local\Ellmgate",
            "managed configuration",
        ),
        (
            r"C:\Users\u\AppData\Local\Ellmgate\managed",
            "managed configuration",
        ),
        (r"C:\ProgramData", "managed configuration"),
        (
            r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox",
            "sandbox scratch",
        ),
        (r"C:\Users\u\AppData\Local\Programs", "Ellmgate engine"),
        (
            r"C:\Users\u\AppData\Local\Programs\Ellmgate",
            "Ellmgate engine",
        ),
    ] {
        let error = check(root).expect_err(root);
        assert!(error.contains(what), "{root}: {error}");
    }
}

#[test]
fn the_helper_folder_is_protected_even_when_the_engine_lives_elsewhere() {
    let protected = protected_folders(
        &Locations {
            provisioned: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed"),
            scratch: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws"),
            machine_managed: None,
            engine_program: Some(Path::new(r"C:\Program Files\Ellmgate\ellmgate-engine.exe")),
            sandbox_helper: Some(Path::new(r"D:\tools\sandbox\ellmgate-sandbox.exe")),
            built_in: &[],
        },
        &env,
    );
    let error =
        refuse_covering_roots(&[String::from(r"D:\tools")], &protected).expect_err("helper folder");
    assert!(error.contains("sandbox helper"), "{error}");
}

#[test]
fn ordinary_project_folders_and_the_scratch_folder_itself_are_allowed() {
    let roots: Vec<String> = [
        r"C:\Users\u\source\repo",
        r"D:\work\repo",
        r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws-1",
        r"C:\Users\u\AppData\Local\Temp\build",
        r"C:\Program Files\Ellmgate\data",
        r"\\server\share\project",
    ]
    .iter()
    .map(|root| root.to_string())
    .collect();
    assert_eq!(refuse_covering_roots(&roots, &protected()), Ok(()));
}

#[test]
fn a_sibling_whose_name_extends_a_protected_folder_is_not_mistaken_for_it() {
    assert!(!covers(r"C:\Users\user", r"C:\Users\u"));
    assert!(!covers(
        r"C:\Users\u\AppData\Local\Ellmgate2",
        r"C:\Users\u\AppData\Local\Ellmgate\managed"
    ));
    assert!(covers(r"C:\", r"C:\anything"));
    assert!(covers(r"\\?\C:\Users", r"c:\users\u"));
}

#[test]
fn only_the_folders_the_helper_cannot_find_itself_are_passed_to_it() {
    let passed = helper_protected_paths(&protected());
    assert_eq!(
        passed,
        vec![
            String::from(r"C:\Users\u\AppData\Local\Ellmgate\managed"),
            String::from(r"C:\ProgramData\Ellmgate"),
            String::from(r"C:\Users\u\AppData\Local\Programs\Ellmgate"),
        ]
    );
}
