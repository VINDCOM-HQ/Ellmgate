-- Session tags.
--
-- Tags are user-chosen labels and can reveal as much as a title ("medical",
-- "legal"), so they get the same per-user AEAD treatment rather than plaintext.
-- The value is a sealed JSON string array; NULL = no tags. Filtering happens
-- client-side after decrypt (the session list is already fully loaded), so we
-- never need to query tags server-side.
ALTER TABLE chat_sessions
    ADD COLUMN tags_ct    bytea,
    ADD COLUMN tags_nonce bytea CHECK (tags_nonce IS NULL OR octet_length(tags_nonce) = 12);
