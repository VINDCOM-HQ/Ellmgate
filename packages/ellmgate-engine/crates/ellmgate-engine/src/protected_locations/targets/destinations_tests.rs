use super::*;

#[test]
fn destination_flags_name_the_folder_that_is_written() {
    let linux = linux();
    assert_protected(&linux, "cp -t ~/.ssh /tmp/k", Dialect::Posix);
    assert_protected(
        &linux,
        r#"cp --target-directory="$HOME/.ssh" /tmp/k"#,
        Dialect::Posix,
    );
    assert_protected(&linux, "install -m 600 -t ~/.ssh k", Dialect::Posix);
    assert_protected(&linux, "tar -xf a.tar -C ~/.ssh", Dialect::Posix);
    assert_protected(&linux, "tar --directory=/home/u -xf a.tar", Dialect::Posix);
    assert_protected(&linux, "unzip a.zip -d ~/.aws", Dialect::Posix);
    let windows = windows();
    assert_protected(
        &windows,
        r"Copy-Item k -Destination ~\.ssh",
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r"Expand-Archive a.zip -DestinationPath ~\.ssh",
        Dialect::PowerShell,
    );
    assert_protected(&windows, r"robocopy p C:\Users\u\.ssh", Dialect::Cmd);
    assert_protected(&windows, r"copy k %USERPROFILE%\.ssh\", Dialect::Cmd);
}

#[test]
fn writes_into_a_folder_that_holds_a_protected_place_are_refused() {
    let linux = linux();
    assert_protected(&linux, "cp -r p/.ssh ~/", Dialect::Posix);
    assert_protected(&linux, "rsync -a p/ ~/", Dialect::Posix);
    assert_protected(&linux, "mv p/.ssh ~/", Dialect::Posix);
    assert_protected(&linux, "tar -x -f a.tar -C ~", Dialect::Posix);
    assert_clear(&linux, "cp -r p ~/backup", Dialect::Posix);
    let windows = windows();
    assert_protected(
        &windows,
        r"Copy-Item p\.ssh ~ -Recurse",
        Dialect::PowerShell,
    );
}

#[test]
fn archives_without_a_destination_write_only_to_the_working_folder() {
    let linux = linux();
    let home = Path::new("/home/u");
    for command in [
        "unzip a.zip",
        "tar -xf a.tar",
        "unzip -l a.zip",
        "tar -tf a.tar",
        "tar -czf out.tgz src",
    ] {
        let found = scan(&linux, home, command, Dialect::Posix);
        let screened = screen_found(&linux, &found, command);
        assert!(
            screened.protected.is_none() && screened.unresolved.is_none(),
            "{command}: {screened:?}"
        );
    }
    let found = scan(
        &linux,
        Path::new("/home/u/.ssh"),
        "tar -xf a.tar",
        Dialect::Posix,
    );
    assert!(screen_found(&linux, &found, "tar").protected.is_some());
}

#[test]
fn destination_flag_forms_name_the_file_written() {
    let linux = linux();
    for command in [
        "curl -so ~/.ssh/authorized_keys https://example.com/k",
        "curl -o~/.ssh/authorized_keys https://example.com/k",
        "curl --output=$HOME/.ssh/authorized_keys https://example.com/k",
        "wget -qO ~/.ssh/authorized_keys https://example.com/k",
        "wget -P ~/.ssh https://example.com/k",
        "git clone https://example.com/r ~/.ssh/r",
        "git worktree add ~/.ssh/w main",
        "npm install --prefix ~/.ssh left-pad",
        "pip install --target ~/.aws requests",
        "cp -l ~/.ssh/id_rsa copy",
        "rsync -a --link-dest=/home/u/.ssh a b",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    assert_guarded(&linux, "cp --parents a/b ~/", Dialect::Posix);
}

#[test]
fn archive_extraction_still_records_a_file_write() {
    let analysis =
        crate::capability::analyse("tar -xf a.tar", Dialect::Posix, &|_| None, &|_| false);
    assert!(analysis.capabilities.contains(&Capability::FileWrite));
}

#[test]
fn abbreviated_and_unknown_long_options_do_not_hide_a_destination() {
    let linux = linux();
    for command in [
        "cp --target=/home/u/.ssh x",
        "cp --t /home/u/.ssh x",
        "mv --target=/home/u/.ssh x",
        "install --target=/home/u/.ssh x",
        "ln -s --target=/home/u/.ssh x",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    assert_guarded(&linux, "cp --weird a b", Dialect::Posix);
    assert_guarded(&linux, "cp -Q a b", Dialect::Posix);
}

#[test]
fn side_files_and_extra_destinations_are_checked() {
    let linux = linux();
    for command in [
        "rsync -a --backup-dir=/home/u/.ssh a b",
        "rsync -a --temp-dir /home/u/.ssh a b",
        "rsync -a --log-file=/home/u/.ssh/log a b",
        "rsync -a --write-batch=/home/u/.ssh/batch a b",
        "git config -f /home/u/.ssh/config user.name x",
        "git config --file /home/u/.ssh/config user.name x",
        "git bundle create /home/u/.ssh/b HEAD",
        "git apply --directory=/home/u/.ssh p.patch",
        "curl -c /home/u/.ssh/jar https://example.com",
        "curl -D /home/u/.ssh/headers https://example.com",
        "curl --trace /home/u/.ssh/trace https://example.com",
        "wget --save-cookies /home/u/.ssh/cookies https://example.com",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    assert_guarded(&linux, "git apply --unsafe-paths p.patch", Dialect::Posix);
}

#[test]
fn archives_that_choose_their_own_paths_are_unresolved() {
    let linux = linux();
    assert_guarded(&linux, "tar -xPf a.tar", Dialect::Posix);
    assert_guarded(&linux, "tar --absolute-names -xf a.tar", Dialect::Posix);
    assert_guarded(&linux, "unzip -: a.zip", Dialect::Posix);
}

#[test]
fn config_folder_options_are_write_positions() {
    let linux = linux();
    for command in [
        "AZURE_CONFIG_DIR=~/.ssh az account show",
        "gpg --homedir ~/.ssh --list-keys",
        "GNUPGHOME=~/.ssh gpg -k",
        "DOCKER_CONFIG=~/.ssh docker ps",
        "docker --config ~/.ssh ps",
        "KUBECACHEDIR=~/.ssh kubectl get pods",
        "kubectl --cache-dir ~/.ssh get pods",
        "CLOUDSDK_CONFIG=~/.ssh gcloud auth list",
        "export AZURE_CONFIG_DIR=~/.ssh",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    for command in [
        "gpg --homedir ~/.gnupg --list-keys",
        "GNUPGHOME=~/.gnupg gpg -k",
        "DOCKER_CONFIG=~/.docker docker ps",
        "export KUBECONFIG=~/.kube/config",
        "export AWS_CONFIG_FILE=~/.aws/config",
        "export DOCKER_CONFIG=~/.docker",
    ] {
        quiet(&linux, command, Dialect::Posix);
    }
}

#[test]
fn container_mounts_of_protected_places_are_denied() {
    let linux = linux();
    for command in [
        "docker run -v ~/.ssh:/k alpine",
        "docker run -v $HOME/.ssh:/k alpine",
        "docker run --mount type=bind,src=$HOME/.ssh,dst=/k alpine",
        "docker run --volume=$HOME/.ssh:/k alpine",
        "podman run -v ~:/h alpine",
        "docker create -v ~/.aws:/a alpine",
        "docker compose run -v ~/.ssh:/k svc",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    asks(&linux, "docker run -v ~/.ssh:/k:ro alpine", Dialect::Posix);
    asks(
        &linux,
        "node tool.js --map=a,~/.ssh/id_rsa:/k",
        Dialect::Posix,
    );
    quiet(&linux, "docker run -v $PWD:/src alpine", Dialect::Posix);
    let windows = windows();
    assert_protected(
        &windows,
        r"docker run -v %USERPROFILE%\.ssh:/k alpine",
        Dialect::Cmd,
    );
    assert_protected(
        &windows,
        r"docker run -v C:\Users\u\.ssh:/k alpine",
        Dialect::Cmd,
    );
}
