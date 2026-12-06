DELETE FROM "mcp_tool_grant" WHERE "reason" = 'legacy_gateway_mcp_tool_allowlist_import';
--> statement-breakpoint

DELETE FROM "__migration_marker" WHERE "marker" = '0166_mcp_legacy_allowlist_import';
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0166_mcp_legacy_allowlist_import';
