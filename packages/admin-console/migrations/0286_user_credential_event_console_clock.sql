CREATE OR REPLACE FUNCTION "ellmgate_record_user_credential_event"()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF enrollment_deployment_check(NEW.tenant_id) THEN
    INSERT INTO public.user_credential_event ("tenant_id", "user_id", "credential_version", "tokens_valid_after", "occurred_at")
    VALUES (
      NEW.tenant_id,
      NEW.id,
      NEW.credential_version,
      NEW.tokens_valid_after,
      date_trunc(
        'milliseconds',
        CASE
          WHEN NEW.tokens_valid_after IS NOT NULL AND NEW.tokens_valid_after IS DISTINCT FROM OLD.tokens_valid_after
            THEN NEW.tokens_valid_after
          ELSE now()
        END
      )
    );
  END IF;
  RETURN NEW;
END;
$fn$;
