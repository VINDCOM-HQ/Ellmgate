UPDATE "policy" SET "type" = 'content-filter' WHERE "type" = 'content_filter';

--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0261_policy_type_content_filter';
