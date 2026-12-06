DROP TABLE IF EXISTS "agents_md_role_assignment";
--> statement-breakpoint
DROP TABLE IF EXISTS "agents_md_user_assignment";
--> statement-breakpoint
DROP TABLE IF EXISTS "agents_md_template";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0197_agents_md_templates';
