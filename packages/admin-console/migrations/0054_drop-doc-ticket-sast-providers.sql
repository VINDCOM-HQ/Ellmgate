-- Drop tables for custom integrations replaced by official MCP servers.
-- doc_provider:    Confluence / Notion / SharePoint custom integration
-- ticket_provider: JIRA / ServiceNow / BMC custom integration
-- sast_provider:   Checkmarx / Semgrep / Sonatype custom integration
DROP TABLE IF EXISTS "doc_provider";
DROP TABLE IF EXISTS "ticket_provider";
DROP TABLE IF EXISTS "sast_provider";
