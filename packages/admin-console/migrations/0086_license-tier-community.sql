CREATE TYPE license_tier_new AS ENUM ('free', 'community', 'enterprise');

ALTER TABLE tenant
  ALTER COLUMN license_tier DROP DEFAULT;

ALTER TABLE tenant
  ALTER COLUMN license_tier TYPE license_tier_new
  USING (
    CASE license_tier::text
      WHEN 'trial' THEN 'community'
      WHEN 'team' THEN 'enterprise'
      WHEN 'free' THEN 'free'
      WHEN 'enterprise' THEN 'enterprise'
      ELSE 'free'
    END
  )::license_tier_new;

ALTER TABLE tenant
  ALTER COLUMN license_tier SET DEFAULT 'free';

DROP TYPE license_tier;

ALTER TYPE license_tier_new RENAME TO license_tier;
