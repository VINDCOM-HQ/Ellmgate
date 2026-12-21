mod windows_manifest_tests {
    const MANIFEST: &str = include_str!("../windows-app-manifest.xml");

    #[test]
    fn the_app_runs_as_the_invoking_user_without_ui_access() {
        let compact: String = MANIFEST.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(compact.contains("<trustInfo xmlns=\"urn:schemas-microsoft-com:asm.v3\">"));
        assert!(
            compact.contains("<requestedExecutionLevel level=\"asInvoker\" uiAccess=\"false\" />")
        );
    }
}

mod bindings_tests {
    fn invoked_commands(bindings: &str) -> std::collections::BTreeSet<String> {
        bindings
            .split("__TAURI_INVOKE<")
            .skip(1)
            .filter_map(|part| part.split("(\"").nth(1))
            .filter_map(|rest| rest.split('"').next())
            .map(String::from)
            .collect()
    }

    #[test]
    fn every_command_is_in_the_app_acl_and_allowed_only_for_the_main_webview() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let bindings = std::fs::read_to_string(root.join("../src/bindings.ts")).expect("bindings");
        let build = std::fs::read_to_string(root.join("build.rs")).expect("build.rs");
        let capability: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(root.join("capabilities/default.json")).expect("capability"),
        )
        .expect("capability json");
        let commands = invoked_commands(&bindings);
        assert!(commands.len() > 20);
        let permissions: Vec<String> = capability["permissions"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        for command in &commands {
            assert!(
                build.contains(&format!("\"{command}\"")),
                "{command} missing from build.rs"
            );
            assert!(
                permissions.contains(&format!("allow-{}", command.replace('_', "-"))),
                "{command} missing from the main window capability"
            );
        }
        assert_eq!(capability["webviews"], serde_json::json!(["main"]));
        assert!(capability.get("windows").is_none());
        assert!(capability.get("remote").is_none());
    }

    #[test]
    fn the_retired_install_cli_command_is_not_exposed() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let bindings = std::fs::read_to_string(root.join("../src/bindings.ts")).expect("bindings");
        let build = std::fs::read_to_string(root.join("build.rs")).expect("build.rs");
        let capability =
            std::fs::read_to_string(root.join("capabilities/default.json")).expect("capability");
        assert!(!invoked_commands(&bindings).contains(&String::from("install_cli")));
        assert!(!build.contains("\"install_cli\""));
        assert!(!capability.contains("allow-install-cli"));
    }
}

#[cfg(debug_assertions)]
mod generated_bindings_tests {
    fn exported_bindings() -> String {
        let exported =
            std::env::temp_dir().join(format!("ellmgate-bindings-{}.ts", uuid::Uuid::new_v4()));
        crate::write_typescript_bindings_to(&crate::ipc_surface(), &exported).expect("export");
        let fresh = std::fs::read_to_string(&exported).expect("fresh bindings");
        let _ = std::fs::remove_file(&exported);
        fresh
    }

    #[test]
    fn the_checked_in_bindings_are_exactly_the_generated_file() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let fresh = exported_bindings();
        if std::env::var_os("ELLMGATE_WRITE_TAURI_BINDINGS").is_some() {
            std::fs::write(root.join("../src/bindings.ts"), &fresh).expect("write bindings");
        }
        let checked_in = std::fs::read_to_string(root.join("../src/bindings.ts"))
            .expect("bindings")
            .replace("\r\n", "\n");
        assert_eq!(
            fresh, checked_in,
            "packages/desktop/src/bindings.ts is stale; rerun this test with ELLMGATE_WRITE_TAURI_BINDINGS=1"
        );
    }

    #[test]
    fn the_generated_types_honour_the_serde_renames() {
        let fresh = exported_bindings();
        for expected in [
            "consoleHost?: string | null",
            "retryAfterSeconds?: number | null",
            "export type EnrollmentRequest = { kind: \"status\" };",
            "allowNetwork: boolean",
            "localPreference: SandboxSpec | null",
            "allowHosts: string[]",
            "expiresAt: string | null",
            "export type AuditEvent =",
            "recordAuditEvent: (event: AuditEvent,",
            "provider: IdentityProvider | null",
        ] {
            assert!(fresh.contains(expected), "{expected}");
        }
        for snake in [
            "console_host",
            "retry_after_seconds",
            "allow_network",
            "expires_at",
            "payloadJson",
        ] {
            assert!(!fresh.contains(snake), "{snake}");
        }
    }

    #[test]
    fn retired_commands_and_events_are_not_generated() {
        let fresh = exported_bindings();
        assert!(fresh.contains("\"sign-in-ended\""));
        for retired in [
            "oidc_exchange_code",
            "oidc_refresh_tokens",
            "oauth_open_webview",
            "read_credential",
            "store_credential",
            "read_oidc_tokens",
            "sign_in_with_password",
            "change_password",
            "loading-window-complete",
            "write_audit_event",
            "prepare_link",
            "prepare_token",
            "UnenrollScope",
            "EnrollmentPrepared",
        ] {
            assert!(!fresh.contains(retired), "{retired}");
        }
    }
}
