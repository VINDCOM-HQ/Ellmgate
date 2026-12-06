use serde_json::{Value, json};

use super::{Activity, Contract, Expiry, ROUTES, RouteSpec, StorageGuard};

pub(crate) const CATALOG_NOTE: &str = "Written by the engine from route_catalog.rs; the engine test route_catalog_tests.rs fails on any difference.";

fn openapi_path(axum_path: &str) -> String {
    axum_path
        .split('/')
        .map(|segment| match segment.strip_prefix(':') {
            Some(name) => format!("{{{name}}}"),
            None => segment.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn entry(spec: &RouteSpec) -> Value {
    json!({
        "method": spec.verb.as_str(),
        "path": openapi_path(spec.path),
        "axumPath": spec.path,
        "operationId": spec.operation_id,
        "tag": spec.tag.as_str(),
        "idParams": spec
            .id_params
            .iter()
            .map(|(name, param)| json!({ "name": name, "kind": param.kind_name() }))
            .collect::<Vec<_>>(),
        "expiry": match spec.expiry {
            Expiry::Locked => "locked",
            Expiry::Open => "open",
        },
        "action": match spec.activity {
            Activity::UserAction => "user_action",
            Activity::Background => "background",
            Activity::Read => "read",
        },
        "storage": match spec.storage {
            StorageGuard::Guarded => "guarded",
            StorageGuard::Unguarded => "unguarded",
        },
        "needsSignedInSession": spec.needs_signed_in_session,
        "bodyLimitBytes": spec.body_limit,
        "revokeApprovalsAfter": spec.revoke_approvals_after,
        "contract": match spec.contract {
            Contract::Public => "public",
        },
        "workspaceScoped": spec.workspace_scoped,
        "botWorker": spec.bot_worker,
        "idempotencyKey": spec.idempotent,
    })
}

pub(crate) fn catalog_json() -> Value {
    json!({
        "version": 1,
        "apiRevision": crate::api_v1::API_REVISION,
        "note": CATALOG_NOTE,
        "routes": ROUTES.iter().map(entry).collect::<Vec<_>>(),
    })
}

pub(crate) fn rendered() -> String {
    let text = serde_json::to_string_pretty(&catalog_json()).unwrap_or_default();
    format!("{text}\n")
}
