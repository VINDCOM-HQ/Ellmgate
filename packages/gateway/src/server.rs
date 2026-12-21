use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use axum::http::{HeaderValue, Method, header};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;

use crate::admin;
use crate::auth::JwtVerifier;
use crate::config::{Config, TrustMode, ignored_static_settings};
use crate::crypto::RootKek;
use crate::db::Db;
use crate::lifecycle::Lifecycle;
use crate::ratelimit::{RateLimitConfig, RateLimiter};
use crate::routes;
use crate::shutdown::{
    self, BACKGROUND_STEP_CAP, DrainDeadline, DrainPlan, ShutdownPolicy, ShutdownReason,
    ShutdownSignals,
};
use crate::state::{
    AdminCacheTtl, AppState, ConsoleToGatewayToken, DeploymentTenant, StreamLimit, TrustedProxies,
};
use crate::trusted_issuers::source::{HttpTrustedIssuerSource, TrustVerification};
use crate::trusted_issuers::sync::TrustSync;
use tokio_util::sync::CancellationToken;

const RUNTIME_STOP_GRACE_ON_ERROR: Duration = Duration::from_secs(1);

pub fn run(extensions: crate::extensions::Extensions) -> Result<()> {
    if crate::health_probe::probe_requested() {
        std::process::exit(crate::health_probe::run_probe());
    }
    install_extensions(extensions)?;
    if crate::web::worker::worker_requested() {
        std::process::exit(crate::web::worker::run_worker());
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .context("tokio runtime")?;
    let outcome = runtime.block_on(serve_gateway());
    let runtime_grace = outcome
        .as_ref()
        .map_or(RUNTIME_STOP_GRACE_ON_ERROR, |remaining| *remaining);
    runtime.shutdown_timeout(runtime_grace);
    outcome.map(|_| ())
}

fn install_extensions(extensions: crate::extensions::Extensions) -> Result<()> {
    if crate::extensions::install(extensions)
        || crate::extensions::current().edition == extensions.edition
    {
        return Ok(());
    }
    anyhow::bail!("the gateway extensions were already installed for another edition")
}

struct BackgroundWork {
    device: crate::device_assertion::runtime::DeviceWorkers,
    eval_shutdown: CancellationToken,
    eval_worker: Option<tokio::task::JoinHandle<()>>,
    trust_shutdown: CancellationToken,
    trust_sync: Option<tokio::task::JoinHandle<()>>,
    usage_shutdown: CancellationToken,
    usage_worker: tokio::task::JoinHandle<()>,
    audit_worker: tokio::task::JoinHandle<()>,
}

async fn finish_shutdown(
    reason: Option<ShutdownReason>,
    plan: DrainPlan,
    deadline: DrainDeadline,
    lifecycle: &Lifecycle,
    work: BackgroundWork,
) -> Duration {
    lifecycle.cut_off_streams();
    let unfinished_tasks = lifecycle
        .drain_tasks(deadline.step_limit(plan.tasks()))
        .await;
    work.eval_shutdown.cancel();
    work.trust_shutdown.cancel();
    work.usage_shutdown.cancel();
    work.device.cancel.cancel();
    let (
        (),
        eval_stopped,
        trust_stopped,
        usage_stopped,
        audit_outbox_stopped,
        feed_stopped,
        audit_stopped,
    ) = tokio::join!(
        crate::web::events::shutdown(deadline.step_limit(BACKGROUND_STEP_CAP)),
        deadline.join_task("evaluation worker", BACKGROUND_STEP_CAP, work.eval_worker),
        deadline.join_task("trusted issuer sync", BACKGROUND_STEP_CAP, work.trust_sync),
        deadline.join_task(
            "usage outbox worker",
            BACKGROUND_STEP_CAP,
            Some(work.usage_worker)
        ),
        deadline.join_task(
            "audit outbox worker",
            BACKGROUND_STEP_CAP,
            Some(work.audit_worker)
        ),
        deadline.join_task("revocation feed", BACKGROUND_STEP_CAP, work.device.feed),
        deadline.join_task(
            "device refusal audit",
            BACKGROUND_STEP_CAP,
            work.device.audit
        ),
    );
    tracing::info!(
        reason = reason.map(ShutdownReason::as_str),
        clean = unfinished_tasks == 0
            && eval_stopped
            && trust_stopped
            && usage_stopped
            && audit_outbox_stopped
            && feed_stopped
            && audit_stopped,
        unfinished_tasks,
        "gateway shutdown complete"
    );
    if !crate::log_export_seam::flush(
        crate::extensions::current(),
        deadline.step_limit(BACKGROUND_STEP_CAP),
    )
    .await
    {
        tracing::warn!("some gateway log lines were not shipped to the admin console before exit");
    }
    deadline.step_limit(Duration::MAX)
}

fn report_outbound_network(network: &crate::outbound::OutboundNetwork) {
    tracing::info!(
        proxy = network.proxy_address().as_deref().unwrap_or("none"),
        bypass = ?network.bypass_rules(),
        extra_ca_certificates = network.extra_ca_count(),
        proxy_resolves_names = network.proxy_resolves_names(),
        "outbound network settings"
    );
    if network.expired_extra_ca_count() > 0 {
        tracing::warn!(
            expired = network.expired_extra_ca_count(),
            "some certificates in GATEWAY_EXTRA_CA_FILE are outside their validity period"
        );
    }
    let ambient = crate::outbound::ambient_proxy_settings(|name| std::env::var(name).ok());
    if !ambient.is_empty() {
        tracing::warn!(
            ignored = ?ambient,
            "the gateway ignores ambient proxy variables; set GATEWAY_OUTBOUND_PROXY and GATEWAY_OUTBOUND_NO_PROXY instead"
        );
    }
}

async fn serve_gateway() -> Result<Duration> {
    crate::dev_dotenv::load_development_dotenv();
    let (cert, key) = crate::inbound_tls::listener_files_from_env()?;
    let inbound_tls = crate::inbound_tls::configured(cert, key)?;
    let config = Config::from_env().context("loading config")?;
    let redis_ca = std::env::var_os(crate::redis_support::REDIS_CA_FILE)
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from);
    let redis_client = crate::redis_support::client(
        secrecy::ExposeSecret::expose_secret(&config.redis_url),
        redis_ca.as_deref(),
    )?;
    crate::outbound::install(config.outbound.clone()).context("outbound network settings")?;

    crate::log_level::init_tracing(&config.log_level);
    report_outbound_network(&config.outbound);
    let shutdown_policy = ShutdownPolicy::from_env().context("shutdown drain settings")?;
    let shutdown_watch = ShutdownSignals::register()
        .context("graceful shutdown signal handlers")?
        .watch();
    crate::log_export_seam::start(crate::extensions::current(), &config);

    let mcp_governance_mode =
        crate::mcp::ensure_mcp_governance_startup().context("mcp governance posture")?;
    tracing::info!(mode = mcp_governance_mode, "mcp governance posture");

    let kek = Arc::new(RootKek::from_secret(&config.encryption_key).context("root KEK init")?);

    let db_url = secrecy::ExposeSecret::expose_secret(&config.database_url);

    crate::db::ensure_database(db_url)
        .await
        .context("ensure database exists")?;

    let db = Db::connect(db_url, config.db_pool_size)
        .await
        .context("postgres connect")?;

    db.assert_rls_enforceable(config.allow_superuser_db)
        .await
        .context("RLS enforceability check")?;

    let reclaimed_versions =
        gateway_core::migration_bands::reconcile_relocated_core_migrations(db.pool())
            .await
            .context("reconciling relocated core migrations")?;
    if !reclaimed_versions.is_empty() {
        tracing::info!(
            versions = ?reclaimed_versions,
            "released relocated core migration versions"
        );
    }

    let mut core_migrator = sqlx::migrate!("./migrations");
    core_migrator.set_ignore_missing(true);
    core_migrator.run(db.pool()).await.context("migrate")?;

    if let Some(migrate) = crate::extensions::current().enterprise_migrator {
        migrate(db.pool()).await.context("enterprise migrate")?;
    }

    db.assert_rls_forced(config.allow_superuser_db)
        .await
        .context("RLS FORCE coverage check")?;

    let redis_manager = crate::redis_support::connect(redis_client)
        .await
        .context("redis connect")?;
    let rate_limiter = RateLimiter::new(
        redis_manager,
        RateLimitConfig {
            per_user_per_minute: config.chat_per_user_per_minute,
            per_tenant_per_minute: config.chat_per_tenant_per_minute,
            requests_per_user_per_minute: config.requests_per_user_per_minute,
            requests_per_tenant_per_minute: config.requests_per_tenant_per_minute,
            bytes_per_user_per_minute: config.bytes_per_user_per_minute,
            bytes_per_tenant_per_minute: config.bytes_per_tenant_per_minute,
            fail_open: config.rate_limit_fail_open,
        },
    );

    let trust_shutdown = tokio_util::sync::CancellationToken::new();
    let console_anchor = crate::trusted_issuers::anchor::ConsoleAnchor::new();
    let (verifier, trust_sync) =
        build_token_trust(&config, trust_shutdown.clone(), console_anchor.clone())?;
    let usage_shutdown = tokio_util::sync::CancellationToken::new();
    let admin::AdminRuntime {
        client: admin_client,
        deployment_tenant,
        usage_worker,
        audit_outbox,
        audit_worker,
    } = admin::build(&config, db.clone(), kek.clone(), usage_shutdown.clone())
        .await
        .context("durable usage accounting")?;

    let (device, device_workers) = crate::device_assertion::runtime::start(
        crate::device_assertion::runtime::DeviceSettings {
            admin_console_url: &config.admin_console_url,
            service_token: config.gateway_to_console_token.clone(),
            anchor: console_anchor,
            console_anchor_pinned: config.trust_mode == TrustMode::Managed
                && matches!(config.trust_verification, TrustVerification::Pinned(_)),
            audit_max_windows: config.device_refusal_audit_max_windows,
        },
        admin_client.clone(),
        rate_limiter.redis().clone(),
    );

    let providers = crate::providers::registry::build_registry()
        .context("building the provider HTTP clients")?;
    let providers = Arc::new(providers);
    let scanner = crate::attachment_hygiene::build_scanner()
        .context("building the attachment scanner HTTP client")?;
    let advisor = crate::advisor::build_advisor(providers.clone(), admin_client.clone());

    let broker_http = crate::routes::mcp_oauth::broker_http_client();
    let mcp_oauth_egress = crate::routes::mcp_oauth::egress::EgressGuard::from_env();
    let mcp_oauth_clients: crate::routes::mcp_oauth::client::SharedDirectory = Arc::new(
        crate::routes::mcp_oauth::client::HttpMcpOauthClientDirectory::new(
            broker_http.clone(),
            config.admin_console_url.clone(),
            config.gateway_to_console_token.clone(),
            deployment_tenant,
        ),
    );

    let mcp_credential_vault = Arc::new(crate::mcp_credentials::McpCredentialVault::new(
        db.clone(),
        kek.clone(),
        Arc::new(
            crate::routes::mcp_oauth::refresh::BrokeredMcpTokenRefresher::new(
                broker_http.clone(),
                mcp_oauth_egress,
                mcp_oauth_clients.clone(),
            ),
        ),
    ));

    let mcp_oauth = Arc::new(crate::routes::mcp_oauth::McpOauthBroker {
        http: broker_http,
        egress: mcp_oauth_egress,
        store: Arc::new(
            crate::routes::mcp_oauth::postgres_store::PostgresTransactionStore::new(
                db.clone(),
                kek.clone(),
            ),
        ),
        vault: Arc::new(
            crate::routes::mcp_oauth::vault::McpCredentialVaultSink::new(
                mcp_credential_vault.clone(),
            ),
        ),
        directory: mcp_oauth_clients,
        sessions: crate::routes::mcp_oauth::session::BrokerSessionCodec::new(kek.clone()),
    });

    crate::web::install_configured(
        config.web_search_url.clone(),
        config.web_category_pack_dir.as_deref(),
        &config.web_search_transport,
    )?;

    let state = AppState {
        db,
        verifier,
        admin: admin_client,
        kek,
        providers,
        rate_limiter,
        scanner,
        advisor,
        trusted_proxies: TrustedProxies(config.trusted_proxy_cidrs.clone().into()),
        admin_cache_ttl: AdminCacheTtl(config.admin_status_cache_ttl_sec),
        stream_limit: StreamLimit(Arc::new(tokio::sync::Semaphore::new(
            config.max_streams_per_pod as usize,
        ))),
        console_token: ConsoleToGatewayToken(config.console_to_gateway_token.clone()),
        deployment_tenant: DeploymentTenant(deployment_tenant),
        audit_outbox: crate::audit_outbox::AuditOutboxHandle::new(audit_outbox),
        title_model: config.title_model.clone(),
        mcp_oauth,
        mcp_credentials: mcp_credential_vault,
        lifecycle: crate::lifecycle::global().clone(),
        device,
    };

    let eval_shutdown = tokio_util::sync::CancellationToken::new();
    let eval_worker = start_eval_worker(&config, &state, eval_shutdown.clone())?;

    if let Some(warning) = config.console_transport.startup_warning() {
        tracing::warn!("{warning}");
    }
    let cors = build_cors(&config.cors_allowed_origins);

    const BODY_LIMIT_BYTES: usize = 48 * 1024 * 1024;

    let gated = routes::gated_router()
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            routes::idempotency::honour,
        ))
        .route_layer(axum::middleware::from_fn_with_state(
            state.clone(),
            routes::enforce_enterprise,
        ));

    let metrics_listener =
        crate::metrics_listener::MetricsListener::bind(config.metrics_bind_addr, state.clone())
            .await?;

    let app = routes::health_router()
        .merge(routes::admin_router())
        .merge(routes::mcp_oauth_router())
        .merge(gated)
        .with_state(state)
        .layer(axum::extract::DefaultBodyLimit::max(BODY_LIMIT_BYTES))
        .layer(request_timeout_layer(Duration::from_secs(300)))
        .layer(axum::middleware::from_fn(crate::budget_warning::attach))
        .layer(axum::middleware::from_fn(
            crate::error_envelope::envelope_errors,
        ))
        .layer(axum::middleware::from_fn(
            crate::request_correlation::correlate,
        ))
        .layer(cors)
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::HeaderName::from_static("referrer-policy"),
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(TraceLayer::new_for_http().make_span_with(path_only_span))
        .layer(axum::middleware::from_fn(
            crate::operational_metrics::observe,
        ));

    let listener = tokio::net::TcpListener::bind(config.bind_addr)
        .await
        .with_context(|| format!("bind {}", config.bind_addr))?;

    tracing::info!(addr = %config.bind_addr, tls = inbound_tls.is_some(), "ellmgate gateway listening");

    shutdown_watch.start_serving();
    let lifecycle = crate::lifecycle::global().clone();
    let (shutdown_trigger, shutdown_observed) =
        shutdown::arm(shutdown_watch, lifecycle.clone(), shutdown_policy);

    let serve = async move {
        if let Some(tls) = inbound_tls {
            crate::inbound_tls::serve(listener, tls, app, shutdown_trigger).await
        } else {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .with_graceful_shutdown(shutdown_trigger)
            .await
        }
    };
    let drained = shutdown::drain_http(serve, shutdown_observed, shutdown_policy).await;
    metrics_listener.stop().await;

    let remaining = finish_shutdown(
        drained.reason,
        drained.plan,
        drained.deadline,
        &lifecycle,
        BackgroundWork {
            device: device_workers,
            eval_shutdown,
            eval_worker,
            trust_shutdown,
            trust_sync,
            usage_shutdown,
            usage_worker,
            audit_worker,
        },
    )
    .await;

    match drained.served {
        Some(Err(error)) => Err(anyhow::Error::from(error).context("serve")),
        Some(Ok(())) | None => Ok(remaining),
    }
}

fn start_eval_worker(
    config: &Config,
    state: &AppState,
    shutdown: CancellationToken,
) -> Result<Option<tokio::task::JoinHandle<()>>> {
    let Some(spawn) = crate::extensions::current().eval_worker else {
        tracing::info!("evaluation worker requires the Enterprise edition");
        return Ok(None);
    };
    spawn(crate::extensions::EvalWorkerDeps {
        admin_console_url: config.admin_console_url.clone(),
        service_token: config.gateway_to_console_token.clone(),
        admin: state.admin.clone(),
        providers: state.providers.clone(),
        shutdown,
    })
    .context("evaluation worker")
}

fn build_token_trust(
    config: &Config,
    shutdown: tokio_util::sync::CancellationToken,
    console_anchor: crate::trusted_issuers::anchor::ConsoleAnchor,
) -> Result<(JwtVerifier, Option<tokio::task::JoinHandle<()>>)> {
    if config.trust_mode == TrustMode::Static {
        tracing::warn!(
            "token trust is pinned by GATEWAY_OIDC_ISSUER or GATEWAY_OIDC_DISCOVERY_URL; SSO changes made in the admin console will not reach this gateway"
        );
        let verifier = JwtVerifier::new(config.oidc.clone())
            .context("building the identity provider HTTP client")?;
        return Ok((verifier, None));
    }
    let ignored = ignored_static_settings(|name| std::env::var(name).ok());
    if !ignored.is_empty() {
        tracing::warn!(
            ?ignored,
            "static OIDC settings are ignored because the admin console manages token trust"
        );
    }
    let verifier = JwtVerifier::managed()
        .context("identity http client")?
        .refreshing_trust_through(console_anchor.clone());
    if matches!(config.trust_verification, TrustVerification::Unsigned) {
        tracing::warn!(
            "GATEWAY_ALLOW_UNSIGNED_TRUST is set: the gateway accepts unsigned identity settings from the admin console; never use this outside local development"
        );
    }
    let source = HttpTrustedIssuerSource::new(
        &config.admin_console_url,
        config.gateway_to_console_token.clone(),
        config.trust_verification.clone(),
    )
    .context("trusted issuer source")?
    .publishing_to(console_anchor.clone());
    let sync = TrustSync::new(verifier.clone(), Arc::new(source))
        .context("trusted issuer sync")?
        .refreshing_on_request_from(console_anchor);
    tracing::info!(
        interval_secs = config.trust_sync_interval.as_secs(),
        "token trust is managed by the admin console"
    );
    Ok((
        verifier,
        Some(sync.spawn(config.trust_sync_interval, shutdown)),
    ))
}

fn path_only_span(request: &axum::http::Request<axum::body::Body>) -> tracing::Span {
    tracing::info_span!(
        "http",
        method = %request.method(),
        path = %request.uri().path(),
    )
}

fn request_timeout_layer(limit: Duration) -> tower_http::timeout::TimeoutLayer {
    tower_http::timeout::TimeoutLayer::with_status_code(
        axum::http::StatusCode::GATEWAY_TIMEOUT,
        limit,
    )
}

fn build_cors(origins: &[String]) -> CorsLayer {
    if origins.is_empty() {
        return CorsLayer::new();
    }
    let allowed: Vec<HeaderValue> = origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(allowed))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
        ])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::CACHE_CONTROL,
            header::HeaderName::from_static(crate::device_proof::DEVICE_PROOF_HEADER),
            header::HeaderName::from_static(crate::trace_context::TRACEPARENT_HEADER),
            header::HeaderName::from_static(ellmgate_engine_api::version::CLIENT_HEADER),
            header::HeaderName::from_static(ellmgate_engine_api::request_id::REQUEST_ID_HEADER),
            header::HeaderName::from_static(crate::usage_delivery::IDEMPOTENCY_KEY_HEADER),
        ])
        .expose_headers([
            header::HeaderName::from_static("x-ellmgate-error-code"),
            header::HeaderName::from_static(ellmgate_engine_api::request_id::REQUEST_ID_HEADER),
            header::HeaderName::from_static(crate::content_dlp::DLP_REDACTIONS_HEADER),
            header::HeaderName::from_static(crate::budget_warning::BUDGET_WARNING_HEADER),
            header::HeaderName::from_static(
                crate::routes::chat::turn_files::ATTACHMENTS_OMITTED_HEADER,
            ),
            header::HeaderName::from_static(
                crate::routes::chat::turn_files::TOOLS_UNAVAILABLE_HEADER,
            ),
        ])
}

#[cfg(test)]
#[path = "server_cors_tests.rs"]
mod cors_tests;

#[cfg(test)]
mod timeout_tests {
    use super::request_timeout_layer;
    use axum::{Router, http::Request, http::StatusCode, routing::get};
    use std::time::Duration;
    use tower::ServiceExt;

    #[tokio::test]
    async fn a_request_that_outlives_the_server_limit_answers_gateway_timeout() {
        let app = Router::new()
            .route(
                "/v1/slow",
                get(|| async {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    "late"
                }),
            )
            .layer(request_timeout_layer(Duration::from_millis(20)));
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/v1/slow")
                    .body(axum::body::Body::empty())
                    .expect("the slow request is well formed"),
            )
            .await
            .expect("the router answers the slow request");
        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    }
}
