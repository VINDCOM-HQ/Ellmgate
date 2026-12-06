CREATE OR REPLACE FUNCTION "ellmgate_record_user_credential_event"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF enrollment_deployment_check(NEW.tenant_id) THEN
    INSERT INTO public.user_credential_event ("tenant_id", "user_id", "credential_version", "tokens_valid_after", "occurred_at")
    VALUES (NEW.tenant_id, NEW.id, NEW.credential_version, NEW.tokens_valid_after, date_trunc('milliseconds', now()));
  END IF;
  RETURN NEW;
END;
$fn$;
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0286_user_credential_event_console_clock';
