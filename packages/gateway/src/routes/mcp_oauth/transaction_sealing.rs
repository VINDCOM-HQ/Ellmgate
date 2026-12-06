use tracing::warn;
use uuid::Uuid;

use crate::crypto::{self, RootKek, Sealed};
use crate::ids::{TenantId, UserId};
use crate::mcp_credentials::{
    AAD_KEY_ISSUER, AAD_KEY_MCP_SERVER, AAD_KEY_SLOT, AAD_KEY_TENANT, AAD_KEY_USER,
    encode_sealed_field_aad,
};

use super::transaction::{AuthorizationTransaction, StoreError};

pub(super) const NONCE_LEN: usize = 12;

pub(super) const SLOT_STATE: &str = "state";
pub(super) const SLOT_VERIFIER: &str = "verifier";
pub(super) const SLOT_CLIENT_SECRET: &str = "client_secret";

const AAD_KEY_CONTEXT: &str = "context";
const AAD_KEY_AUTHORIZATION: &str = "authorization";
const AAD_KEY_SERVER_NAME: &str = "server_name";
const AAD_KEY_RESOURCE: &str = "resource";
const AAD_KEY_CLIENT: &str = "client";
const AAD_KEY_AUTH_METHOD: &str = "auth_method";
const AAD_KEY_AUTHORIZE_ENDPOINT: &str = "authorize_endpoint";
const AAD_KEY_TOKEN_ENDPOINT: &str = "token_endpoint";
const AAD_KEY_REDIRECT: &str = "redirect";
const AAD_KEY_SCOPES: &str = "scopes";
const AAD_KEY_ISSUER_PARAMETER: &str = "issuer_parameter";
const AAD_CONTEXT_VALUE: &str = "mcp_oauth_transaction";

pub(super) fn seal_slot(
    kek: &RootKek,
    binding: &ProtocolBinding,
    slot: &str,
    plaintext: &str,
) -> Result<Sealed, StoreError> {
    let aad = binding.aad(slot)?;
    crypto::seal(
        kek,
        binding.tenant,
        binding.user,
        &aad,
        plaintext.as_bytes(),
    )
    .map_err(|_| {
        warn!("mcp oauth transaction slot could not be sealed");
        StoreError::Unavailable
    })
}

pub(super) fn open_slot(
    kek: &RootKek,
    binding: &ProtocolBinding,
    slot: &str,
    ciphertext: Option<Vec<u8>>,
    nonce: Option<Vec<u8>>,
) -> Result<String, StoreError> {
    let (Some(ciphertext), Some(nonce)) = (ciphertext, nonce) else {
        warn!("mcp oauth transaction row is missing a sealed slot");
        return Err(StoreError::Unavailable);
    };
    let nonce: [u8; NONCE_LEN] = nonce.try_into().map_err(|_| {
        warn!("mcp oauth transaction row carries a malformed nonce");
        StoreError::Unavailable
    })?;
    let aad = binding.aad(slot)?;
    let plaintext = crypto::open(
        kek,
        binding.tenant,
        binding.user,
        &aad,
        &Sealed { ciphertext, nonce },
    )
    .map_err(|_| {
        warn!(
            event = "mcp_oauth_transaction_unauthenticated",
            "mcp oauth transaction slot failed authentication for its own row"
        );
        StoreError::Unavailable
    })?;
    String::from_utf8(plaintext).map_err(|_| {
        warn!("mcp oauth transaction slot is not utf8");
        StoreError::Unavailable
    })
}

pub(super) struct ProtocolBinding {
    pub(super) tenant: TenantId,
    pub(super) user: UserId,
    pub(super) authorization_id: Uuid,
    pub(super) server_name: String,
    pub(super) mcp_server_id: Option<String>,
    pub(super) resource: String,
    pub(super) issuer: String,
    pub(super) client_id: String,
    pub(super) token_endpoint_auth_method: String,
    pub(super) authorization_endpoint: String,
    pub(super) token_endpoint: String,
    pub(super) redirect_uri: String,
    pub(super) scopes: Vec<String>,
    pub(super) issuer_parameter_supported: bool,
}

impl ProtocolBinding {
    pub(super) fn of(transaction: &AuthorizationTransaction) -> Self {
        Self {
            tenant: transaction.tenant_id,
            user: transaction.user_id,
            authorization_id: transaction.id,
            server_name: transaction.server_name.clone(),
            mcp_server_id: transaction.mcp_server_id.clone(),
            resource: transaction.resource.clone(),
            issuer: transaction.issuer.clone(),
            client_id: transaction.client_id.clone(),
            token_endpoint_auth_method: transaction.token_endpoint_auth_method.clone(),
            authorization_endpoint: transaction.authorization_endpoint.clone(),
            token_endpoint: transaction.token_endpoint.clone(),
            redirect_uri: transaction.redirect_uri.clone(),
            scopes: transaction.scopes.clone(),
            issuer_parameter_supported: transaction.issuer_parameter_supported,
        }
    }

    pub(super) fn aad(&self, slot: &str) -> Result<Vec<u8>, StoreError> {
        let tenant = self.tenant.as_uuid().to_string();
        let user = self.user.as_uuid().to_string();
        let authorization = self.authorization_id.to_string();
        let scopes = self.scopes.join(" ");
        let issuer_parameter = if self.issuer_parameter_supported {
            "true"
        } else {
            "false"
        };

        let mut entries = vec![
            (AAD_KEY_CONTEXT, AAD_CONTEXT_VALUE),
            (AAD_KEY_TENANT, tenant.as_str()),
            (AAD_KEY_USER, user.as_str()),
            (AAD_KEY_AUTHORIZATION, authorization.as_str()),
            (AAD_KEY_SLOT, slot),
            (AAD_KEY_SERVER_NAME, self.server_name.as_str()),
            (AAD_KEY_RESOURCE, self.resource.as_str()),
            (AAD_KEY_ISSUER, self.issuer.as_str()),
            (AAD_KEY_CLIENT, self.client_id.as_str()),
            (
                AAD_KEY_AUTH_METHOD,
                self.token_endpoint_auth_method.as_str(),
            ),
            (
                AAD_KEY_AUTHORIZE_ENDPOINT,
                self.authorization_endpoint.as_str(),
            ),
            (AAD_KEY_TOKEN_ENDPOINT, self.token_endpoint.as_str()),
            (AAD_KEY_REDIRECT, self.redirect_uri.as_str()),
            (AAD_KEY_ISSUER_PARAMETER, issuer_parameter),
        ];
        if let Some(id) = self
            .mcp_server_id
            .as_deref()
            .filter(|value| !value.is_empty())
        {
            entries.push((AAD_KEY_MCP_SERVER, id));
        }
        if !scopes.is_empty() {
            entries.push((AAD_KEY_SCOPES, scopes.as_str()));
        }

        encode_sealed_field_aad(&entries).map_err(|_| {
            warn!("mcp oauth transaction associated data could not be encoded");
            StoreError::Unavailable
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::mcp_oauth::transaction::NewTransaction;
    use secrecy::SecretString;
    use std::sync::Arc;

    fn kek() -> Arc<RootKek> {
        Arc::new(RootKek::from_secret(&SecretString::from("k".repeat(32))).expect("root kek"))
    }

    fn sample() -> AuthorizationTransaction {
        AuthorizationTransaction::new(NewTransaction {
            tenant_id: TenantId::new(Uuid::new_v4()),
            user_id: UserId::new(Uuid::new_v4()),
            server_name: "jira".to_string(),
            mcp_server_id: Some("mcp-server-7".to_string()),
            resource: "https://mcp.example.com/mcp".to_string(),
            issuer: "https://auth.example.com".to_string(),
            client_id: "client-abc".to_string(),
            client_secret: None,
            token_endpoint_auth_method: "none".to_string(),
            authorization_endpoint: "https://auth.example.com/authorize".to_string(),
            token_endpoint: "https://auth.example.com/token".to_string(),
            redirect_uri: "https://gw.example.com/mcp/oauth/callback".to_string(),
            scopes: vec!["read".to_string()],
            issuer_parameter_supported: true,
            state: "the-state".to_string(),
            code_verifier: "the-verifier".to_string(),
            launch_token: "the-launch-token".to_string(),
        })
    }

    #[test]
    fn a_sealed_slot_round_trips_under_its_own_binding() {
        let kek = kek();
        let transaction = sample();
        let binding = ProtocolBinding::of(&transaction);
        let sealed =
            seal_slot(&kek, &binding, SLOT_VERIFIER, transaction.code_verifier()).expect("seal");
        let opened = open_slot(
            &kek,
            &binding,
            SLOT_VERIFIER,
            Some(sealed.ciphertext.clone()),
            Some(sealed.nonce.to_vec()),
        )
        .expect("open");
        assert_eq!(opened, transaction.code_verifier());
        assert!(
            open_slot(
                &kek,
                &binding,
                SLOT_STATE,
                Some(sealed.ciphertext.clone()),
                Some(sealed.nonce.to_vec()),
            )
            .is_err(),
            "a verifier ciphertext must not open in the state slot"
        );

        let mut repointed = ProtocolBinding::of(&transaction);
        repointed.token_endpoint = "https://evil.example.com/token".to_string();
        assert!(
            open_slot(
                &kek,
                &repointed,
                SLOT_VERIFIER,
                Some(sealed.ciphertext),
                Some(sealed.nonce.to_vec()),
            )
            .is_err(),
            "a rewritten token endpoint must make the verifier unopenable"
        );
    }

    #[test]
    fn every_bound_protocol_field_changes_the_associated_data() {
        let transaction = sample();
        let base = ProtocolBinding::of(&transaction)
            .aad(SLOT_STATE)
            .expect("aad");

        type BindingMutation = Box<dyn Fn(&mut ProtocolBinding)>;
        let mutations: Vec<BindingMutation> = vec![
            Box::new(|b| b.tenant = TenantId::new(Uuid::new_v4())),
            Box::new(|b| b.user = UserId::new(Uuid::new_v4())),
            Box::new(|b| b.authorization_id = Uuid::new_v4()),
            Box::new(|b| b.server_name = "confluence".to_string()),
            Box::new(|b| b.mcp_server_id = Some("mcp-server-8".to_string())),
            Box::new(|b| b.mcp_server_id = None),
            Box::new(|b| b.resource = "https://evil.example.com/mcp".to_string()),
            Box::new(|b| b.issuer = "https://evil.example.com".to_string()),
            Box::new(|b| b.client_id = "other-client".to_string()),
            Box::new(|b| b.token_endpoint_auth_method = "client_secret_basic".to_string()),
            Box::new(|b| {
                b.authorization_endpoint = "https://evil.example.com/authorize".to_string();
            }),
            Box::new(|b| b.token_endpoint = "https://evil.example.com/token".to_string()),
            Box::new(|b| b.redirect_uri = "https://evil.example.com/cb".to_string()),
            Box::new(|b| b.scopes = vec!["admin".to_string()]),
            Box::new(|b| b.scopes = Vec::new()),
            Box::new(|b| b.issuer_parameter_supported = false),
        ];

        for mutate in mutations {
            let mut binding = ProtocolBinding::of(&transaction);
            mutate(&mut binding);
            assert_ne!(
                base,
                binding.aad(SLOT_STATE).expect("aad"),
                "rewriting a bound protocol field must make the row unopenable rather than \
                 repointing a live transaction"
            );
        }

        for slot in [SLOT_VERIFIER, SLOT_CLIENT_SECRET] {
            assert_ne!(
                base,
                ProtocolBinding::of(&transaction).aad(slot).expect("aad"),
                "the slot label must separate the three sealed columns"
            );
        }
    }

    #[test]
    fn the_associated_data_names_this_module_so_it_cannot_collide_with_a_credential_row() {
        let transaction = sample();
        let aad = ProtocolBinding::of(&transaction)
            .aad(SLOT_STATE)
            .expect("aad");
        let rendered = String::from_utf8_lossy(&aad).to_string();
        assert!(rendered.contains(AAD_CONTEXT_VALUE));
        assert!(!rendered.contains(transaction.state()));
        assert!(!rendered.contains(transaction.code_verifier()));
    }
}
