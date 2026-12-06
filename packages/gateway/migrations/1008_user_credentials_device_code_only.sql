SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
SELECT set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true);
SELECT set_config('app.rls_bypass', 'true', true);

DELETE FROM user_credentials WHERE auth_type <> 'device-code';

ALTER TABLE user_credentials DROP CONSTRAINT IF EXISTS user_credentials_auth_type_check;

ALTER TABLE user_credentials
    ADD CONSTRAINT user_credentials_auth_type_check CHECK (auth_type = 'device-code');
