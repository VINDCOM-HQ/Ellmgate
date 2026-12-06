DROP POLICY IF EXISTS chat_sessions_retention_purge_select ON chat_sessions;
CREATE POLICY chat_sessions_retention_purge_select ON chat_sessions FOR SELECT
    USING (
        tenant_id = (SELECT gw_tenant())
        AND updated_at < nullif(current_setting('app.session_retention_cutoff', true), '')::timestamptz
    );

DROP POLICY IF EXISTS chat_sessions_retention_purge_delete ON chat_sessions;
CREATE POLICY chat_sessions_retention_purge_delete ON chat_sessions FOR DELETE
    USING (
        tenant_id = (SELECT gw_tenant())
        AND updated_at < nullif(current_setting('app.session_retention_cutoff', true), '')::timestamptz
    );
