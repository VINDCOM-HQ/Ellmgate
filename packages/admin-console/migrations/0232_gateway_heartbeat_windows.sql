DO $mig$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'gateway_device_heartbeat' AND column_name = 'bucket_start'
  ) THEN
    ALTER TABLE "gateway_device_heartbeat" RENAME COLUMN "bucket_start" TO "window_start";
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'gateway_device_heartbeat_tenant_id_instance_id_bucket_start_pk'
  ) THEN
    ALTER TABLE "gateway_device_heartbeat"
      RENAME CONSTRAINT "gateway_device_heartbeat_tenant_id_instance_id_bucket_start_pk"
      TO "gateway_device_heartbeat_tenant_id_instance_id_window_start_pk";
  END IF;
END
$mig$;
