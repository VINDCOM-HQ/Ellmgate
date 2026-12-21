#![doc = "Shared gateway contracts (traits and data types) used by both the community gateway binary and the omittable enterprise crate."]

pub mod admin;
pub mod advisor;
pub mod attachment_hygiene;
pub mod auth;
pub mod auth_context;
pub mod bot_delegation;
pub mod clock;
pub mod content_dlp;
pub mod crypto;
pub mod db;
pub mod device_heartbeat;
pub mod device_refusal;
pub mod entitlement;
pub mod error;
pub mod error_family;
pub mod error_house;
pub mod ids;
pub mod mcp;
pub mod mcp_tool_call_capture;
pub mod mcp_tool_hash;
pub mod migration_bands;
pub mod providers;
pub mod provisional_usage;
pub mod quota;
pub mod reply_redactor;
pub mod request_options;
pub mod service_refusal;
pub mod session_export;
pub mod usage_estimate;
pub mod usage_meter;
pub mod web_denial;

pub mod transport_policy;
