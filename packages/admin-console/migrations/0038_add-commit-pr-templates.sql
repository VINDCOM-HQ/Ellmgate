-- Add commit message and PR body template columns to devops_config
ALTER TABLE devops_config
  ADD COLUMN commit_template JSONB DEFAULT NULL,
  ADD COLUMN pr_template JSONB DEFAULT NULL;
