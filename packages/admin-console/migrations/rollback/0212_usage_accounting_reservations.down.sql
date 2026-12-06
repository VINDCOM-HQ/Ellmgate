DROP TABLE IF EXISTS token_limit_reservation;
DROP POLICY IF EXISTS gateway_budget_reservation_deployment_guard ON gateway_budget_reservation;
ALTER TABLE gateway_budget_reservation DROP COLUMN IF EXISTS pricing_rates, DROP COLUMN IF EXISTS pricing_source;
DROP INDEX IF EXISTS token_usage_event_reservation_idx;
ALTER TABLE token_usage_event
  DROP CONSTRAINT IF EXISTS token_usage_event_pricing_status_check,
  DROP CONSTRAINT IF EXISTS token_usage_event_measurement_check,
  DROP COLUMN IF EXISTS pricing_status,
  DROP COLUMN IF EXISTS pricing_source,
  DROP COLUMN IF EXISTS pricing_as_of,
  DROP COLUMN IF EXISTS pricing_rates,
  DROP COLUMN IF EXISTS currency,
  DROP COLUMN IF EXISTS measurement_source,
  DROP COLUMN IF EXISTS occurred_at,
  DROP COLUMN IF EXISTS reservation_id;
ALTER TABLE token_usage_daily DROP COLUMN IF EXISTS unpriced_request_count, DROP COLUMN IF EXISTS estimated_request_count;
