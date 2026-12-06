pub use crate::{
    AppState, bot_seam, clock, config, config_get, permission, prompt, storage, tools,
};

pub mod bot_mode {
    pub use crate::bot_mode::{BotMode, configure_bot_mode, current};
}

pub mod config_signature {
    pub use crate::config_signature::{PublicKey, SIGNATURE_HEADER, derive_kid, sha256_hex};
}

pub mod enrollment {
    pub mod client {
        pub use crate::enrollment::client::configured;
        #[cfg(target_os = "linux")]
        pub use crate::enrollment::client::{PinnedAttempt, enroll_pinned};
    }
    pub mod console {
        pub use crate::enrollment::console::AdminConsole;
    }
    pub mod device_cert {
        pub use crate::enrollment::device_cert::{DEVICE_ASSERTION_HEADER, DEVICE_CERT_HEADER};
    }
    pub mod envelope {
        pub use crate::enrollment::envelope::{
            BoundTyp, Expected, extend_with_chain, parse_header, verify_ed25519,
        };
    }
    pub mod policy {
        pub use crate::enrollment::policy::{PolicyInput, load_machine_policy};
    }
    pub mod protocol {
        pub use crate::enrollment::protocol::{
            DeviceSigningKey, new_nonce, parse_token, thumbprint,
        };
    }
    #[cfg(any(test, feature = "testing"))]
    pub use crate::enrollment::test_console;
    pub mod user_key_headers {
        pub use crate::enrollment::user_key_headers::canonical_htu;
    }
    pub mod user_key_protocol {
        pub use crate::enrollment::user_key_protocol::ath;
    }
}

pub mod api_v1 {
    pub use crate::api_v1::correlation::correlate;
    pub use crate::api_v1::envelope::envelope_errors;
    pub use crate::api_v1::middleware::{handshake, response_headers};
    pub use crate::api_v1::workspace_header::{WORKSPACE_HEADER, decode, encode};
    pub use crate::api_v1::{bot_worker_operation, bot_worker_operations, bot_worker_routes};
}

pub mod gateway_device {
    pub use crate::gateway_device::client;
}

pub mod house_headers {
    pub use crate::house_headers::{current_request_id, request_id};
}

pub mod host_identity {
    pub use crate::host_identity::resolve_hostname;
}

pub mod host_instructions {
    pub use crate::host_instructions::publish;
}

pub mod ids {
    pub use crate::ids::{IdKind, guard};
}

pub mod network_proxy {
    pub use crate::network_proxy::{
        ManagedProxy, ProxySource, UPSTREAM_VARIABLES, UrlError, apply_with,
        canonical_bypass_entry, canonical_url, parse_managed, route,
    };
}

pub mod network_trust {
    pub use crate::network_trust::{CaProblem, TrustSet, TrustedCa, inspect, tls_config_with};
}

pub mod provision {
    pub use crate::provision::{CONFIG_FORMAT_UNSUPPORTED, config_format_status, decode_claims};
    #[cfg(target_os = "linux")]
    pub use crate::provision::{OverlayInput, overlay_from_parts};
}

pub mod runtime_auth {
    #[cfg(any(test, feature = "testing"))]
    pub use crate::runtime_auth::CredentialTestGuard;
    pub use crate::runtime_auth::{
        bearer, drop_credential, guard_storage, install_bound_credential, valid_bearer,
    };
}

pub mod serve_drain {
    pub use crate::serve_drain::{report, serve};
}

pub mod shutdown {
    pub use crate::shutdown::{DRAIN_DEADLINE, FLUSH_DEADLINE, token, watch_signals};
}

pub mod turn_gate {
    pub use crate::turn_gate::{ModelRef, Refusal};
}
