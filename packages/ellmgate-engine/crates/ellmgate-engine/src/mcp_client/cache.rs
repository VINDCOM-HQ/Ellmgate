use ellmgate_engine_api::mcp::McpInventoryProblem;

use super::wire::parse_inventory;
use super::*;

fn cache() -> &'static RwLock<Inventory> {
    static CACHE: OnceLock<RwLock<Inventory>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(Inventory::empty(Arc::new(SystemClock))))
}

pub fn snapshot() -> Inventory {
    match cache().read() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

pub(super) fn store(inventory: Inventory) {
    match cache().write() {
        Ok(mut guard) => *guard = inventory,
        Err(poisoned) => *poisoned.into_inner() = inventory,
    }
}

pub(super) fn mutate(apply: impl FnOnce(&mut Inventory)) {
    match cache().write() {
        Ok(mut guard) => apply(&mut guard),
        Err(poisoned) => apply(&mut poisoned.into_inner()),
    }
}

pub fn invalidate() {
    mutate(|inventory| {
        *inventory = Inventory::empty(inventory.clock.clone());
    });
}

enum FetchOutcome {
    Fresh(Box<Inventory>),
    Unmodified,
    Failed(McpInventoryProblem),
}

const PERSONA_UNAVAILABLE_CODE: &str = "persona_not_available";

pub(super) fn refusal_problem(status: StatusCode, code: Option<&str>) -> McpInventoryProblem {
    match status {
        StatusCode::UNAUTHORIZED => McpInventoryProblem::SignInRequired,
        StatusCode::FORBIDDEN if code == Some(PERSONA_UNAVAILABLE_CODE) => {
            McpInventoryProblem::PersonaUnavailable
        }
        StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS => {
            McpInventoryProblem::GatewayUnavailable
        }
        status if status.is_client_error() => McpInventoryProblem::AccessRefused,
        _ => McpInventoryProblem::GatewayUnavailable,
    }
}

pub(super) fn inventory_url(base_url: &str, persona: Option<&str>) -> String {
    match persona {
        Some(name) => format!(
            "{base_url}/api/v1/mcp-inventory?persona={}",
            crate::mcp_revocation::encode_path_segment(name)
        ),
        None => format!("{base_url}/api/v1/mcp-inventory"),
    }
}

async fn fetch_inventory(
    client: &reqwest::Client,
    endpoint: &crate::gateway::Endpoint,
    etag: Option<&str>,
    clock: Arc<dyn Clock>,
    persona: Option<&str>,
) -> FetchOutcome {
    let url = inventory_url(&endpoint.base_url, persona);
    let Ok(request) =
        crate::gateway_device::request(client, reqwest::Method::GET, &url, &endpoint.token)
    else {
        return FetchOutcome::Failed(McpInventoryProblem::GatewayUnavailable);
    };
    let mut request = request
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_millis(INVENTORY_TIMEOUT_MS));
    if let Some(etag) = etag {
        request = request.header(header::IF_NONE_MATCH, etag);
    }
    let Ok(response) = request.send().await else {
        tracing::warn!("mcp inventory refresh could not reach the gateway");
        return FetchOutcome::Failed(McpInventoryProblem::GatewayUnavailable);
    };
    if response.status() == StatusCode::NOT_MODIFIED {
        return FetchOutcome::Unmodified;
    }
    if !response.status().is_success() {
        crate::gateway_device::observe(response.status().as_u16(), response.headers());
        let code = response
            .headers()
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok());
        let problem = refusal_problem(response.status(), code);
        tracing::warn!(
            status = %response.status(),
            code = code.unwrap_or_default(),
            problem = problem.as_str(),
            "mcp inventory refresh was refused"
        );
        return FetchOutcome::Failed(problem);
    }
    let next_etag = response
        .headers()
        .get(header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let Ok(body) = response.bytes().await else {
        return FetchOutcome::Failed(McpInventoryProblem::GatewayUnavailable);
    };
    match parse_inventory(&body, next_etag, clock) {
        Some(inventory) => FetchOutcome::Fresh(Box::new(inventory)),
        None => {
            tracing::warn!("mcp inventory response could not be read");
            FetchOutcome::Failed(McpInventoryProblem::GatewayUnavailable)
        }
    }
}

pub async fn refresh_inventory(client: &reqwest::Client, force: bool) {
    let Some(endpoint) = crate::gateway::endpoint() else {
        return;
    };
    refresh_inventory_from(client, &endpoint, force).await
}

pub async fn refresh_inventory_from(
    client: &reqwest::Client,
    endpoint: &crate::gateway::Endpoint,
    force: bool,
) {
    let current = snapshot();
    if !force && !current.needs_background_refresh() {
        return;
    }
    let etag = if force { None } else { current.etag.clone() };
    let persona = current.persona.clone();
    match fetch_inventory(
        client,
        endpoint,
        etag.as_deref(),
        current.clock.clone(),
        persona.as_deref(),
    )
    .await
    {
        FetchOutcome::Fresh(inventory) => store(Inventory {
            persona,
            ..*inventory
        }),
        FetchOutcome::Unmodified => mutate(|inventory| {
            inventory.issued_at_ms = inventory.clock.now_ms();
            inventory.refresh_problem = None;
        }),
        FetchOutcome::Failed(problem) => mutate(|inventory| {
            inventory.refresh_problem = Some(problem);
        }),
    }
}

pub(super) fn serves_persona(inventory: &Inventory, persona: Option<&str>) -> bool {
    inventory.persona.as_deref() == persona
}

pub async fn inventory_for(client: &reqwest::Client, persona: Option<String>) -> Inventory {
    if serves_persona(&snapshot(), persona.as_deref()) {
        refresh_inventory(client, false).await;
        let refreshed = snapshot();
        if serves_persona(&refreshed, persona.as_deref()) {
            return refreshed;
        }
    }
    let clock = snapshot().clock;
    let unloaded = Inventory {
        persona: persona.clone(),
        ..Inventory::empty(clock.clone())
    };
    let Some(endpoint) = crate::gateway::endpoint() else {
        return unloaded;
    };
    let fetched = match fetch_inventory(client, &endpoint, None, clock, persona.as_deref()).await {
        FetchOutcome::Fresh(inventory) => Inventory {
            persona,
            ..*inventory
        },
        FetchOutcome::Unmodified => unloaded,
        FetchOutcome::Failed(problem) => Inventory {
            refresh_problem: Some(problem),
            ..unloaded
        },
    };
    store(fetched.clone());
    fetched
}

#[cfg(test)]
#[path = "refresh_problem_tests.rs"]
mod refresh_problem_tests;
