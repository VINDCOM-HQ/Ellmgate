use super::*;

#[test]
fn credential_clis_are_found_behind_global_options() {
    for command in [
        "kubectl -n default config set-credentials u --exec-command=/bin/sh",
        "docker --log-level debug login -u u --password-stdin reg",
        "aws --region x configure set aws_secret_access_key s",
        "aws configure --profile p",
        "az -o none login",
        "gcloud --project p auth activate-service-account --key-file k.json",
        "git -C . config --global credential.helper store",
        "kubectl --insecure-skip-tls-verify --weird-flag config view",
        "echo | ssh-keygen -q -N '' -C -l",
    ] {
        assert!(credential(command, Dialect::Posix), "{command}");
    }
    for command in [
        "kubectl -n x get pods",
        "kubectl config view",
        "docker ps",
        "aws s3 ls",
        "aws configure get region",
        "az account show",
        "gcloud auth list",
        "gcloud auth print-access-token",
        "git config --global --get credential.helper",
        "git -C sub status",
        "ssh-keygen -F host",
        "ssh-keygen -lf x.pub",
        "ssh-keygen -y -f key",
    ] {
        assert!(!credential(command, Dialect::Posix), "{command}");
    }
}

#[test]
fn the_wider_credential_list_is_recognised() {
    for command in [
        "git credential-store store",
        "git credential-cache erase",
        "git-credential-store erase",
        "oc login https://cluster",
        "oc config set-context x",
        "aws eks update-kubeconfig --name c",
        "az aks get-credentials -n c -g g",
        "gcloud container clusters get-credentials c",
        "gpg --recv-keys ABC",
        "gpg --quick-add-uid x y",
        "gpg --passwd x",
        "gpg --sign-key x",
        "gpg --imp k.asc",
        "gpg --delete-secret-keys x",
        "security add-generic-password -a a -s s -w w",
        "security import k.p12",
        "python3 -m keyring set svc user",
        "keyring del svc user",
    ] {
        assert!(credential(command, Dialect::Posix), "{command}");
    }
    for command in [
        "gpg --sign f",
        "gpg --list-keys",
        "security find-generic-password -s s",
    ] {
        assert!(!credential(command, Dialect::Posix), "{command}");
    }
    assert!(credential("cmdkey /add:host /user:u /pass:p", Dialect::Cmd));
    assert!(credential(
        "certutil -user -addstore My c.cer",
        Dialect::Cmd
    ));
    assert!(credential(
        r"Import-PfxCertificate -FilePath c.pfx -CertStoreLocation Cert:\CurrentUser\My",
        Dialect::PowerShell
    ));
    assert!(credential(
        "New-StoredCredential -Target t",
        Dialect::PowerShell
    ));
}

#[test]
fn credential_areas_write_unless_a_listed_read() {
    assert_credential(
        &[
            "kubectl config set-cluster x",
            "kubectl config unset users.x",
            "kubectl config use x",
            "/usr/local/bin/kubectl config set-context x",
            "kubectl.exe config delete-user u",
            "oc project myproj",
            "oc login -u x",
            "docker context export x",
            "docker-credential-desktop store",
            "docker-credential-osxkeychain erase",
            "aws configure sso",
            "aws configure add-model",
            "aws sso logout",
            "aws --cli-auto-prompt configure set region x",
            "az account clear",
            "az acr login -n r",
            "az config set core.x=y",
            "az extension add -n x",
            "az cloud set -n AzureChinaCloud",
            "az ad sp create-for-rbac --sdk-auth",
            "az.cmd login",
            "gcloud beta auth login",
            "gcloud auth application-default set-quota-project p",
            "gcloud auth configure-docker",
            "gcloud config configurations activate x",
            "gcloud alpha container clusters get-credentials c",
            "gcloud components install kubectl",
            "gpg --quick-addkey fp",
            "gpg --key-edit x",
            "gpg --card-edit",
            "gpg --locate-keys a@b",
            "gpg --frobnicate",
            "ssh-keygen -f ~/.ssh/k",
            "ssh-keygen -t ed25519 -f ~/.ssh/id_new",
            "ssh-keygen -t ed25519",
            "ssh-keygen -s ca -I id k.pub",
            "ssh-keygen -Y sign -f k -n file x",
            "ssh-keygen -R host",
            "security -i",
            "security set-keychain-settings",
            "security list-keychains -s a",
            "security default-keychain -s x",
            "security cms -S",
            "keyring --disable",
            "keyring -b x set s u",
            "python3 -m keyring -p p del s u",
            "git config --gl credential.helper store",
            "git config alias.x '!rm -rf ~'",
            "git -C config config --global credential.helper store",
            "git credential-manager configure",
            "git credential-manager unconfigure",
        ],
        Dialect::Posix,
        true,
    );
    assert_credential(
        &[
            "kubectl config view",
            "kubectl config current-context",
            "kubectl get pods -o yaml -l app=x -A",
            "kubectl -o yaml get pods",
            "kubectl apply -f x.yaml",
            "docker build .",
            "docker context ls",
            "docker-credential-desktop list",
            "aws configure list",
            "aws s3 ls",
            "az account show",
            "az account get-access-token",
            "az vm list",
            "gcloud auth list",
            "gcloud beta auth print-identity-token",
            "gcloud config get-value project",
            "gcloud config configurations list",
            "gcloud components list",
            "gcloud compute instances list",
            "gpg --list-keys",
            "gpg -k",
            "gpg --verify f.sig",
            "gpg -d f.gpg",
            "gpg --armor --export x",
            "gpg -ae -r x f",
            "ssh-keygen -lf k.pub",
            "ssh-keygen -t ed25519 -f ./deploy_key -N ''",
            "ssh-keygen -F host",
            "ssh-keygen -y -f k",
            "ssh-keygen -B -f k.pub",
            "security find-generic-password -s s",
            "security list-keychains",
            "security dump-keychain",
            "security cms -D -i f",
            "keyring get s u",
            "keyring --list-backends",
            "git config --global --get user.name",
            "git config --list --show-origin",
            "git config user.name x",
            "git -C sub status",
            "git --no-pager -P log",
        ],
        Dialect::Posix,
        false,
    );
    assert_credential(
        &[
            "cmdkey /generic:x /user:u /pass:p",
            "cmdkey /delete:x",
            "certutil -user -repairstore My 1",
            "certutil -f -user -addstore Root c.cer",
        ],
        Dialect::Cmd,
        true,
    );
    assert_credential(
        &[
            "cmdkey /list",
            "certutil -dump c.cer",
            "certutil -hashfile f SHA256",
        ],
        Dialect::Cmd,
        false,
    );
}

#[test]
fn git_config_is_a_credential_area_only_for_code_and_credential_keys() {
    assert_credential(
        &[
            "git config --global core.editor vim",
            "git config --global url.x.insteadOf y",
            "git config --global include.path p",
            "git config --system includeIf.gitdir:x.path p",
            "git config --global --weird k v",
            "git config --global $KEY v",
        ],
        Dialect::Posix,
        true,
    );
    assert_credential(
        &[
            "git config --global user.name x",
            "git config --global init.defaultBranch main",
            "git config --system pull.rebase true",
            "git config --global core.autocrlf input",
        ],
        Dialect::Posix,
        false,
    );
    let linux = linux();
    for command in [
        "git config core.pager \"sh -c 'echo k >> ~/.ssh/authorized_keys'\"",
        "git config --global alias.x '!echo k >> ~/.ssh/authorized_keys'",
        "git config set core.sshCommand \"cat > ~/.ssh/authorized_keys\"",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    assert!(
        analysis_of("git config core.pager less", Dialect::Posix)
            .capabilities
            .contains(&Capability::ArbitraryCode)
    );
}

#[test]
fn credential_walks_fail_safe() {
    for command in [
        "gcloud container clusters --http-timeout=30 get-credentials c",
        "gcloud components --x install",
        "git credential-store --file=$HOME/.git-credentials store",
        "git credential-cache --timeout=1 store",
        "kubectl config",
        "az configure --defaults group=x",
        "az devops login",
        "gcloud compute config-ssh",
        "oc registry login",
        "oc new-project x",
        "aws login",
        "aws logout",
        "git config --global --rename-section foo credential",
        "git config --rename-section foo core",
        "git config --remove-section alias",
        "git config --global --edit",
        "git config --global -e",
        "git config edit --global",
        "git config alias.x '!sh'",
    ] {
        assert!(credential(command, Dialect::Posix), "{command}");
    }
    for command in [
        "git config --rename-section foo bar",
        "gcloud config get project",
        "gcloud auth application-default print-access-token",
        "az config get",
        "az extension list",
        "az extension show -n x",
        "aws sso list-accounts",
        "aws sso list-account-roles",
        "git -v",
        "git --version",
        "git config alias.co checkout",
        "gcloud compute instances list",
        "gcloud compute ssh vm --zone=z",
    ] {
        assert!(!credential(command, Dialect::Posix), "{command}");
    }
}

#[test]
fn kubectl_plugins_are_not_aliases() {
    let scratch = identity_scratch("kuberc");
    std::fs::create_dir_all(&scratch).unwrap_or_else(|error| panic!("{error}"));
    let kuberc = scratch.join("kuberc");
    std::fs::write(&kuberc, "apiVersion: kubectl.config.k8s.io/v1beta1\nkind: Preference\naliases:\n  - name: getn\n    command: get\n").unwrap_or_else(|error| panic!("{error}"));
    let linux = linux();
    let plugin = verdict(
        &linux,
        &format!(
            "KUBERC={} kubectl myplugin",
            kuberc
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/")
        ),
        Dialect::Posix,
    );
    let alias = verdict(
        &linux,
        &format!(
            "KUBERC={} kubectl getn",
            kuberc
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/")
        ),
        Dialect::Posix,
    );
    assert!(plugin.unresolved.is_none(), "{plugin:?}");
    assert!(alias.unresolved.is_some(), "{alias:?}");
}
