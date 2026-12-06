CREATE TABLE "getting_started_task_progress" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "task_id" varchar(64) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'pending',
  "completed_at" timestamp with time zone,
  "completed_by_user_id" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX "getting_started_task_progress_tenant_task_unique_idx"
  ON "getting_started_task_progress" ("tenant_id", "task_id");
CREATE INDEX "getting_started_task_progress_tenant_idx"
  ON "getting_started_task_progress" ("tenant_id");

CREATE TABLE "getting_started_user_state" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "checklist_dismissed_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX "getting_started_user_state_tenant_user_unique_idx"
  ON "getting_started_user_state" ("tenant_id", "user_id");
CREATE INDEX "getting_started_user_state_tenant_idx"
  ON "getting_started_user_state" ("tenant_id");
