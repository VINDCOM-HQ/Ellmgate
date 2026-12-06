ALTER TABLE chat_messages
    ADD COLUMN IF NOT EXISTS turn_parameters_ct bytea,
    ADD COLUMN IF NOT EXISTS turn_parameters_nonce bytea;

ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_turn_parameters_pair_check;
ALTER TABLE chat_messages
    ADD CONSTRAINT chat_messages_turn_parameters_pair_check
    CHECK ((turn_parameters_ct IS NULL) = (turn_parameters_nonce IS NULL));
