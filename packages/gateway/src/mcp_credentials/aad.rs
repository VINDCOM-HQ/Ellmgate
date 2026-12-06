use thiserror::Error;

use crate::ids::{TenantId, UserId};

use super::identity::{
    McpAudienceBinding, McpCredentialPurpose, McpCredentialSlot, McpIssuer, McpResourceAudience,
    McpServerId,
};

pub const SEALED_FIELD_AAD_DOMAIN_LABEL: &[u8] = b"ellmgate:sealed-field:v1";
pub const MAX_AAD_CONTEXT_ENTRIES: usize = 32;
pub const MAX_AAD_CONTEXT_KEY_LEN: usize = 256;
pub const MAX_AAD_CONTEXT_VALUE_LEN: usize = 1024;
const LENGTH_PREFIX_BYTES: usize = 4;

pub const AAD_KEY_TENANT: &str = "tenant";
pub const AAD_KEY_USER: &str = "user";
pub const AAD_KEY_MCP_SERVER: &str = "mcp_server";
pub const AAD_KEY_PURPOSE: &str = "purpose";
pub const AAD_KEY_AUDIENCE: &str = "audience";
pub const AAD_KEY_SLOT: &str = "slot";
pub const AAD_KEY_GENERATION: &str = "generation";
pub const AAD_KEY_ISSUER: &str = "issuer";
pub const AAD_KEY_AUDIENCE_BINDING: &str = "audience_binding";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum SealedFieldAadError {
    #[error("sealed field aad context entry count is out of range")]
    EntryCount,
    #[error("sealed field aad context key length is out of range")]
    KeyLength,
    #[error("sealed field aad context value length is out of range")]
    ValueLength,
    #[error("sealed field aad context has a duplicate key")]
    DuplicateKey,
}

pub fn encode_sealed_field_aad(entries: &[(&str, &str)]) -> Result<Vec<u8>, SealedFieldAadError> {
    if entries.is_empty() || entries.len() > MAX_AAD_CONTEXT_ENTRIES {
        return Err(SealedFieldAadError::EntryCount);
    }

    for (key, value) in entries {
        let key_len = key.len();
        if key_len == 0 || key_len > MAX_AAD_CONTEXT_KEY_LEN {
            return Err(SealedFieldAadError::KeyLength);
        }
        let value_len = value.len();
        if value_len == 0 || value_len > MAX_AAD_CONTEXT_VALUE_LEN {
            return Err(SealedFieldAadError::ValueLength);
        }
    }

    let mut sorted: Vec<(&str, &str)> = entries.to_vec();
    sorted.sort_by(|left, right| left.0.as_bytes().cmp(right.0.as_bytes()));
    if sorted.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(SealedFieldAadError::DuplicateKey);
    }

    let total = sorted.iter().fold(
        SEALED_FIELD_AAD_DOMAIN_LABEL.len() + LENGTH_PREFIX_BYTES,
        |running, (key, value)| {
            running + LENGTH_PREFIX_BYTES + key.len() + LENGTH_PREFIX_BYTES + value.len()
        },
    );

    let mut aad = Vec::with_capacity(total);
    aad.extend_from_slice(SEALED_FIELD_AAD_DOMAIN_LABEL);
    aad.extend_from_slice(&u32_be(sorted.len()));
    for (key, value) in sorted {
        aad.extend_from_slice(&u32_be(key.len()));
        aad.extend_from_slice(key.as_bytes());
        aad.extend_from_slice(&u32_be(value.len()));
        aad.extend_from_slice(value.as_bytes());
    }

    Ok(aad)
}

fn u32_be(value: usize) -> [u8; LENGTH_PREFIX_BYTES] {
    let truncated = u32::try_from(value).unwrap_or(u32::MAX);
    truncated.to_be_bytes()
}

pub struct McpCredentialAad<'a> {
    pub tenant: TenantId,
    pub user: UserId,
    pub mcp_server_id: &'a McpServerId,
    pub purpose: &'a McpCredentialPurpose,
    pub audience: &'a McpResourceAudience,
    pub issuer: Option<&'a McpIssuer>,
    pub audience_binding: McpAudienceBinding,
    pub slot: McpCredentialSlot,
    pub rotation_generation: i64,
}

impl McpCredentialAad<'_> {
    pub fn encode(&self) -> Result<Vec<u8>, SealedFieldAadError> {
        let tenant = self.tenant.as_uuid().to_string();
        let user = self.user.as_uuid().to_string();
        let generation = self.rotation_generation.to_string();
        let mut entries = vec![
            (AAD_KEY_TENANT, tenant.as_str()),
            (AAD_KEY_USER, user.as_str()),
            (AAD_KEY_MCP_SERVER, self.mcp_server_id.as_str()),
            (AAD_KEY_PURPOSE, self.purpose.as_str()),
            (AAD_KEY_AUDIENCE, self.audience.as_str()),
            (AAD_KEY_AUDIENCE_BINDING, self.audience_binding.as_wire()),
            (AAD_KEY_SLOT, self.slot.as_wire()),
            (AAD_KEY_GENERATION, generation.as_str()),
        ];
        if let Some(issuer) = self.issuer {
            entries.push((AAD_KEY_ISSUER, issuer.as_str()));
        }
        encode_sealed_field_aad(&entries)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn decode(bytes: &[u8]) -> Vec<(String, String)> {
        let label = SEALED_FIELD_AAD_DOMAIN_LABEL.len();
        assert_eq!(&bytes[..label], SEALED_FIELD_AAD_DOMAIN_LABEL);
        let mut offset = label;
        let count = read_u32(bytes, &mut offset);
        let mut out = Vec::new();
        for _ in 0..count {
            let key = read_field(bytes, &mut offset);
            let value = read_field(bytes, &mut offset);
            out.push((key, value));
        }
        assert_eq!(offset, bytes.len(), "encoding must be fully consumed");
        out
    }

    fn read_u32(bytes: &[u8], offset: &mut usize) -> usize {
        let mut buf = [0u8; 4];
        buf.copy_from_slice(&bytes[*offset..*offset + 4]);
        *offset += 4;
        u32::from_be_bytes(buf) as usize
    }

    fn read_field(bytes: &[u8], offset: &mut usize) -> String {
        let len = read_u32(bytes, offset);
        let value = String::from_utf8(bytes[*offset..*offset + len].to_vec()).expect("utf8");
        *offset += len;
        value
    }

    #[test]
    fn encoding_matches_the_admin_console_wire_format() {
        let encoded = encode_sealed_field_aad(&[("user", "u"), ("tenant", "t")]).expect("encode");
        let mut expected = Vec::new();
        expected.extend_from_slice(b"ellmgate:sealed-field:v1");
        expected.extend_from_slice(&2u32.to_be_bytes());
        expected.extend_from_slice(&6u32.to_be_bytes());
        expected.extend_from_slice(b"tenant");
        expected.extend_from_slice(&1u32.to_be_bytes());
        expected.extend_from_slice(b"t");
        expected.extend_from_slice(&4u32.to_be_bytes());
        expected.extend_from_slice(b"user");
        expected.extend_from_slice(&1u32.to_be_bytes());
        expected.extend_from_slice(b"u");
        assert_eq!(
            encoded, expected,
            "the Rust encoder must produce byte-identical output to \
             encodeSealedFieldAad in packages/admin-console/src/lib/server/sealed-fields.ts"
        );
    }

    #[test]
    fn entry_order_does_not_change_the_encoding() {
        let forward = encode_sealed_field_aad(&[("a", "1"), ("b", "2"), ("c", "3")]).expect("fwd");
        let reverse = encode_sealed_field_aad(&[("c", "3"), ("b", "2"), ("a", "1")]).expect("rev");
        assert_eq!(forward, reverse);
    }

    #[test]
    fn length_prefixes_make_the_encoding_injective_across_separator_confusion() {
        let left = encode_sealed_field_aad(&[("tenant", "a|b"), ("user", "c")]).expect("left");
        let right = encode_sealed_field_aad(&[("tenant", "a"), ("user", "b|c")]).expect("right");
        assert_ne!(
            left, right,
            "a separator-joined scheme would collide these two distinct identity tuples; \
             length prefixes are what stop one row's ciphertext being replayable under another"
        );
    }

    #[test]
    fn every_field_boundary_is_recoverable_from_the_encoding_alone() {
        let entries = [
            ("tenant", "a\u{1f}b"),
            ("user", "c\u{0}d"),
            ("mcp_server", "\u{4}\u{0}\u{0}\u{0}"),
        ];
        let encoded = encode_sealed_field_aad(&entries).expect("encode");
        let decoded = decode(&encoded);
        assert_eq!(decoded.len(), 3);
        assert_eq!(
            decoded[0],
            ("mcp_server".into(), "\u{4}\u{0}\u{0}\u{0}".into())
        );
        assert_eq!(decoded[1], ("tenant".into(), "a\u{1f}b".into()));
        assert_eq!(decoded[2], ("user".into(), "c\u{0}d".into()));
    }

    #[test]
    fn duplicate_keys_are_rejected() {
        assert_eq!(
            encode_sealed_field_aad(&[("tenant", "a"), ("tenant", "b")]),
            Err(SealedFieldAadError::DuplicateKey)
        );
    }

    #[test]
    fn empty_and_oversized_contexts_are_rejected() {
        assert_eq!(
            encode_sealed_field_aad(&[]),
            Err(SealedFieldAadError::EntryCount)
        );
        let long_key = "k".repeat(MAX_AAD_CONTEXT_KEY_LEN + 1);
        assert_eq!(
            encode_sealed_field_aad(&[(long_key.as_str(), "v")]),
            Err(SealedFieldAadError::KeyLength)
        );
        let long_value = "v".repeat(MAX_AAD_CONTEXT_VALUE_LEN + 1);
        assert_eq!(
            encode_sealed_field_aad(&[("k", long_value.as_str())]),
            Err(SealedFieldAadError::ValueLength)
        );
        assert_eq!(
            encode_sealed_field_aad(&[("k", "")]),
            Err(SealedFieldAadError::ValueLength)
        );
    }

    fn context(
        tenant: TenantId,
        user: UserId,
        server: &McpServerId,
        purpose: &McpCredentialPurpose,
        audience: &McpResourceAudience,
        slot: McpCredentialSlot,
        generation: i64,
    ) -> Vec<u8> {
        context_with_issuer(
            tenant,
            user,
            server,
            purpose,
            audience,
            None,
            (slot, generation),
        )
    }

    fn context_with_issuer(
        tenant: TenantId,
        user: UserId,
        server: &McpServerId,
        purpose: &McpCredentialPurpose,
        audience: &McpResourceAudience,
        issuer: Option<&McpIssuer>,
        slotted: (McpCredentialSlot, i64),
    ) -> Vec<u8> {
        let (slot, generation) = slotted;
        McpCredentialAad {
            tenant,
            user,
            mcp_server_id: server,
            purpose,
            audience,
            issuer,
            audience_binding: McpAudienceBinding::GatewayOnly,
            slot,
            rotation_generation: generation,
        }
        .encode()
        .expect("encode")
    }

    #[test]
    fn an_absent_issuer_is_a_different_context_from_any_present_issuer() {
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let server = McpServerId::parse("server-a").expect("server");
        let purpose = McpCredentialPurpose::parse("mcp_access").expect("purpose");
        let audience = McpResourceAudience::canonicalise("https://a.example.com/mcp").expect("aud");
        let issuer = McpIssuer::canonicalise("https://auth.example.com").expect("issuer");
        let other_issuer = McpIssuer::canonicalise("https://evil.example.com").expect("issuer");

        let absent = context_with_issuer(
            tenant,
            user,
            &server,
            &purpose,
            &audience,
            None,
            (McpCredentialSlot::Access, 0),
        );
        let present = context_with_issuer(
            tenant,
            user,
            &server,
            &purpose,
            &audience,
            Some(&issuer),
            (McpCredentialSlot::Access, 0),
        );
        let swapped = context_with_issuer(
            tenant,
            user,
            &server,
            &purpose,
            &audience,
            Some(&other_issuer),
            (McpCredentialSlot::Access, 0),
        );
        assert_ne!(absent, present);
        assert_ne!(present, swapped);
        assert_ne!(absent, swapped);
    }

    #[test]
    fn every_identity_component_changes_the_credential_aad() {
        let tenant = TenantId::new(Uuid::new_v4());
        let other_tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let other_user = UserId::new(Uuid::new_v4());
        let server = McpServerId::parse("server-a").expect("server");
        let other_server = McpServerId::parse("server-b").expect("server");
        let purpose = McpCredentialPurpose::parse("mcp_access").expect("purpose");
        let other_purpose = McpCredentialPurpose::parse("mcp_admin").expect("purpose");
        let audience = McpResourceAudience::canonicalise("https://a.example.com/mcp").expect("aud");
        let other_audience =
            McpResourceAudience::canonicalise("https://b.example.com/mcp").expect("aud");

        let base = context(
            tenant,
            user,
            &server,
            &purpose,
            &audience,
            McpCredentialSlot::Access,
            0,
        );

        let variants = [
            context(
                other_tenant,
                user,
                &server,
                &purpose,
                &audience,
                McpCredentialSlot::Access,
                0,
            ),
            context(
                tenant,
                other_user,
                &server,
                &purpose,
                &audience,
                McpCredentialSlot::Access,
                0,
            ),
            context(
                tenant,
                user,
                &other_server,
                &purpose,
                &audience,
                McpCredentialSlot::Access,
                0,
            ),
            context(
                tenant,
                user,
                &server,
                &other_purpose,
                &audience,
                McpCredentialSlot::Access,
                0,
            ),
            context(
                tenant,
                user,
                &server,
                &purpose,
                &other_audience,
                McpCredentialSlot::Access,
                0,
            ),
            context(
                tenant,
                user,
                &server,
                &purpose,
                &audience,
                McpCredentialSlot::Refresh,
                0,
            ),
            context(
                tenant,
                user,
                &server,
                &purpose,
                &audience,
                McpCredentialSlot::Access,
                1,
            ),
        ];

        for variant in variants {
            assert_ne!(
                base, variant,
                "each identity component must change the AAD, otherwise ciphertext \
                 is portable between rows"
            );
        }
    }
}
