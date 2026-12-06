DO $$
DECLARE
  dup RECORD;
BEGIN
  FOR dup IN
    SELECT u.id
    FROM "user" u
    JOIN (
      SELECT tenant_id, lower(email) AS email_lower,
             (array_agg(id ORDER BY
               (last_login_at IS NULL) ASC,
               last_login_at DESC NULLS LAST,
               created_at ASC
             ))[1] AS canonical_id
      FROM "user"
      GROUP BY tenant_id, lower(email)
      HAVING count(*) > 1
    ) dup_groups
      ON u.tenant_id = dup_groups.tenant_id
     AND lower(u.email) = dup_groups.email_lower
     AND u.id <> dup_groups.canonical_id
    WHERE u.last_login_at IS NULL
      AND u.is_owner = false
  LOOP
    BEGIN
      DELETE FROM "user" WHERE id = dup.id;
    EXCEPTION WHEN foreign_key_violation THEN
      RAISE NOTICE 'Skipped deleting duplicate user % (still referenced by another table)', dup.id;
    END;
  END LOOP;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS "user_tenant_email_idx" ON "user" ("tenant_id", lower("email"));
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipped creating user_tenant_email_idx: duplicate emails remain where more than one row has signed in -- resolve those manually, then retry';
END $$;
