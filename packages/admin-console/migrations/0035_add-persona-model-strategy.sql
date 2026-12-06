ALTER TABLE agent_persona
  ADD COLUMN model_strategy VARCHAR(32) NOT NULL DEFAULT 'inherit'
    CHECK (model_strategy IN ('inherit', 'user-choice', 'fixed')),
  ADD COLUMN model VARCHAR(255);
