-- Server-scoped purge of per-user MCP credentials.

DROP POLICY IF EXISTS mcp_user_credentials_server_purge_select ON mcp_user_credentials;
CREATE POLICY mcp_user_credentials_server_purge_select ON mcp_user_credentials FOR SELECT
    USING (
        tenant_id = (SELECT gw_tenant())
        AND mcp_server_id = nullif(current_setting('app.mcp_server_purge', true), '')
    );

DROP POLICY IF EXISTS mcp_user_credentials_server_purge_delete ON mcp_user_credentials;
CREATE POLICY mcp_user_credentials_server_purge_delete ON mcp_user_credentials FOR DELETE
    USING (
        tenant_id = (SELECT gw_tenant())
        AND mcp_server_id = nullif(current_setting('app.mcp_server_purge', true), '')
    );
