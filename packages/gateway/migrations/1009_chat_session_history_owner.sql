ALTER TABLE chat_sessions
    ADD COLUMN IF NOT EXISTS history_owner text NOT NULL DEFAULT 'client';

ALTER TABLE chat_sessions DROP CONSTRAINT IF EXISTS chat_sessions_history_owner_check;
ALTER TABLE chat_sessions
    ADD CONSTRAINT chat_sessions_history_owner_check CHECK (history_owner IN ('client', 'server'));
