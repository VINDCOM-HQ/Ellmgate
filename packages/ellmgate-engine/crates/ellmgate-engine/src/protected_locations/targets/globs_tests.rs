use super::*;

#[test]
fn globs_that_could_reach_a_protected_place_are_refused() {
    let linux = linux();
    assert_protected(&linux, "cp evil ~/.ss?/authorized_keys", Dialect::Posix);
    assert_protected(&linux, "rm -rf ~/.ss?", Dialect::Posix);
    assert_protected(&linux, "cp evil ~/.{ssh,cache}/k", Dialect::Posix);
    assert_protected(&linux, "rm -rf /*", Dialect::Posix);
    assert!(policy(&linux, "rm -rf ~/*", Dialect::Posix).contains(&Capability::RootDelete));
    assert!(protected(&linux, "rm -rf ~/*", Dialect::Posix).is_none());
    assert!(policy(&linux, "rm -rf ./*", Dialect::Posix).contains(&Capability::RootDelete));
    assert_clear(&linux, "rm -rf target/*.o", Dialect::Posix);
    assert_clear(&linux, "rm -f *.log", Dialect::Posix);
    assert_clear(&linux, "rm -rf build/*", Dialect::Posix);
    let windows = windows();
    assert_protected(
        &windows,
        r"Remove-Item ~\* -Recurse -Force",
        Dialect::PowerShell,
    );
}

#[test]
fn a_fifty_way_brace_bomb_is_unresolved_not_expanded() {
    let linux = linux();
    let bomb = format!("rm -rf ~/{}", "{a,b}".repeat(12));
    assert_guarded(&linux, &format!("{bomb}*"), Dialect::Posix);
}

#[test]
fn hostile_and_truncated_input_never_panics_and_stays_bounded() {
    let env = linux();
    let started = std::time::Instant::now();
    let mut inputs: Vec<String> = [
        "echo 'unterminated",
        "echo \"unterminated",
        "echo ${",
        "echo $'",
        "cat <<A <<B",
        "echo $((",
        "touch {a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}{o,p}{q,r}{s,t}{u,v}*",
        "rm -rf ~/{{{{{{{{{{{{{{{{{{{{a,b}}}}}}}}}}}}}}}}}}}}*",
    ]
    .iter()
    .map(|text| text.to_string())
    .collect();
    inputs.push(format!("echo {}", "(".repeat(5000)));
    inputs.push(format!("rm {}b", "*a".repeat(400)));
    inputs.push("x ".repeat(20000));
    inputs.extend((0..300).map(|seed| noise(seed, 1 + (seed as usize * 7) % 200)));
    for input in &inputs {
        for dialect in [Dialect::Posix, Dialect::PowerShell, Dialect::Cmd] {
            let screened = verdict(&env, input, dialect);
            assert!(screened.policy.len() < 10_000);
        }
    }
    let matched = super::super::paths::component_matches(&"*a".repeat(400), &"a".repeat(800), true);
    assert!(matched);
    assert!(
        started.elapsed() < std::time::Duration::from_secs(60),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn a_workspace_glob_is_expanded_instead_of_asking() {
    let scratch = identity_scratch("glob");
    let work = scratch.join("work");
    std::fs::create_dir_all(work.join("scripts")).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(work.join("scripts").join("a.sh"), "x")
        .unwrap_or_else(|error| panic!("{error}"));
    let env = Environment::new(
        std::env::consts::OS,
        scratch.join("home"),
        HashMap::new(),
        Vec::new(),
        work.clone(),
    );
    let screened = verdict(&env, "chmod +x scripts/*.sh", Dialect::Posix);
    assert!(
        screened.unresolved.is_none() && screened.protected.is_none(),
        "{screened:?}"
    );
}

#[test]
fn a_huge_command_is_still_scanned_and_never_quietly_allowed() {
    let linux = linux();
    let command = format!("mytool {} ~/.ssh", "x ".repeat(3000));
    assert_guarded(&linux, &command, Dialect::Posix);
}

#[test]
fn a_glob_over_a_huge_folder_stops_at_the_budget() {
    let scratch = identity_scratch("glob-budget");
    let work = scratch.join("work");
    let folder = work.join("many");
    std::fs::create_dir_all(&folder).unwrap_or_else(|error| panic!("{error}"));
    for index in 0..2100 {
        std::fs::write(folder.join(format!("f{index}.txt")), "x")
            .unwrap_or_else(|error| panic!("{error}"));
    }
    let env = Environment::new(
        std::env::consts::OS,
        scratch.join("home"),
        HashMap::new(),
        Vec::new(),
        work,
    );
    let screened = verdict(&env, "chmod +x many/*.sh", Dialect::Posix);
    assert!(screened.unresolved.is_some(), "{screened:?}");
}
