DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'chat_shares'
          AND column_name = 'export_id'
    ) THEN
        TRUNCATE TABLE chat_shares;
        ALTER TABLE chat_shares ADD COLUMN export_id uuid NOT NULL;
    END IF;
END
$$;

ALTER TABLE chat_shares ADD COLUMN IF NOT EXISTS leaf_message_id uuid;
ALTER TABLE chat_shares ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE chat_shares ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'chat_shares'
          AND column_name = 'expires_at'
          AND is_nullable = 'YES'
    ) THEN
        ALTER TABLE chat_shares ALTER COLUMN expires_at SET NOT NULL;
    END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS chat_shares_export_id_key ON chat_shares (export_id);

DROP POLICY IF EXISTS chat_shares_update ON chat_shares;
CREATE POLICY chat_shares_update ON chat_shares FOR UPDATE
    USING (tenant_id = (SELECT gw_tenant()) AND owner_user_id = (SELECT gw_user()))
    WITH CHECK (tenant_id = (SELECT gw_tenant()) AND owner_user_id = (SELECT gw_user()));
