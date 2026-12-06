-- Owner RLS break-glass (core chat tables): additive permissive bypass policy
-- per RLS table. Relocated from packages/gateway/migrations/0012_rls_break_glass.sql,
-- which collided with enterprise migration 0012_hivemind_runtime in the shared
-- _sqlx_migrations table (core and enterprise migrators both target the gateway
-- database, so their version numbers must be disjoint; core owns 0001-0011,
-- enterprise owns 0012+).
--
-- OR'd with the existing gw_tenant()/gw_user() isolation policies; grants access
-- only when session GUC app.rls_bypass = 'true'. The Rust gateway never sets that
-- GUC, so these stay dormant for gateway traffic. Exercised solely by the admin
-- console's owner break-glass path. FORCE RLS and the runtime RLS guards remain
-- in force; this adds a policy, it does not relax FORCE or require a BYPASSRLS role.

DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'chat_sessions',
    'chat_messages',
    'user_credentials',
    'chat_folders',
    'chat_shares',
    'chat_message_attachments',
    'user_device_keys',
    'chat_message_tool_events'
  ];
BEGIN
  FOREACH t IN ARRAY tables
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_break_glass', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO public USING (current_setting(''app.rls_bypass'', true) = ''true'') WITH CHECK (current_setting(''app.rls_bypass'', true) = ''true'')',
      t || '_break_glass',
      t
    );
  END LOOP;
END $$;
