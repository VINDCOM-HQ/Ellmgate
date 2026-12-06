-- Add routing_rules JSONB column to agent_persona for multi-model routing
ALTER TABLE agent_persona
  ADD COLUMN IF NOT EXISTS routing_rules JSONB NOT NULL DEFAULT '[]'::jsonb;
