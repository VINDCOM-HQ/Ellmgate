-- Seed built-in TUI agents (build, plan, general, explore) into agent_persona
-- for all existing tenants that don't already have them.
-- Uses INSERT ... WHERE NOT EXISTS for idempotent operation.

INSERT INTO "agent_persona" ("tenant_id", "name", "description", "mode", "prompt", "color", "hidden", "permission", "enabled")
SELECT t.id, v.name, v.description, v.mode, v.prompt, v.color, v.hidden, v.permission::jsonb, v.enabled
FROM "tenant" t
CROSS JOIN (VALUES
  (
    'build',
    'Main working agent. Runs whichever tools its permission rules allow.',
    'primary',
    'You are the default execution agent. Carry out user requests by using available tools according to your configured permissions. Focus on accuracy, safety, and clear communication.',
    '#10B981',
    false,
    '{"*": "allow", "question": "allow", "plan_enter": "allow"}',
    true
  ),
  (
    'plan',
    'Planning agent. Investigates and drafts plans; file edits are blocked.',
    'primary',
    'You are the planning agent. Analyze requests, research the codebase, and produce detailed implementation plans. You cannot edit or write files — only read and search.',
    '#F59E0B',
    false,
    '{"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "bash": "allow", "websearch": "allow", "webfetch": "allow", "question": "allow", "plan_exit": "allow"}',
    true
  ),
  (
    'general',
    'Sub-agent for delegated work that needs several steps: digging into a question, making a change and checking it.',
    'subagent',
    'You are a general-purpose sub-agent. Handle complex, multi-step tasks delegated to you. Use all available tools except todo management to research, implement, and verify your work.',
    '#6366F1',
    false,
    '{"*": "allow", "todoread": "deny", "todowrite": "deny"}',
    true
  ),
  (
    'explore',
    'Read-only explorer for this repository. Ask it where something lives or how the code works; it searches with glob, grep and read and reports back with file paths and line numbers. Say how deep to go: quick, medium or very thorough.',
    'subagent',
    'You are a read-only exploration agent. Quickly find files, search code, and answer questions about the codebase. You cannot modify any files.',
    '#06B6D4',
    false,
    '{"*": "deny", "grep": "allow", "glob": "allow", "list": "allow", "read": "allow", "bash": "allow", "webfetch": "allow", "websearch": "allow", "codesearch": "allow"}',
    true
  )
) AS v(name, description, mode, prompt, color, hidden, permission, enabled)
WHERE NOT EXISTS (
  SELECT 1 FROM "agent_persona" ap
  WHERE ap.tenant_id = t.id AND ap.name = v.name
);
