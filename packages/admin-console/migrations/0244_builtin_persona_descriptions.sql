UPDATE "agent_persona" AS ap
SET "description" = v.description
FROM (VALUES
  ('build', 'd581af83a3ee0a2d3e2e33443036f0f8', 'Main working agent. Runs whichever tools its permission rules allow.'),
  ('plan', 'c0a28bb7f925330c4aa1ead4a2928d07', 'Planning agent. Investigates and drafts plans; file edits are blocked.'),
  ('general', 'cf8bde65fc0d5a2177c7e0f8860cde36', 'Sub-agent for delegated work that needs several steps: digging into a question, making a change and checking it.'),
  ('explore', 'dcb1014f8915b3e4d0c6601c287199d7', 'Read-only explorer for this repository. Ask it where something lives or how the code works; it searches with glob, grep and read and reports back with file paths and line numbers. Say how deep to go: quick, medium or very thorough.')
) AS v(name, previous_md5, description)
WHERE ap.name = v.name
  AND md5(ap.description) = v.previous_md5;
