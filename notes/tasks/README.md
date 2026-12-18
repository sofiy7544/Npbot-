# Task state files

For work that spans several steps or sessions. One file per task: `YYYY-MM-DD-<short-name>.md`. Keep it short —
only what a new session needs to continue (no chat history). Delete the file (or move the result into the right
CLAUDE.md / DECISIONS.md) when the task is finished and deployed.

```markdown
# <task>
Goal: …
Learned (facts that took effort to find): …
Done: …            (commits)
Decisions: …       (and why)
Files changed: …
Left to do: …
Checks passed: lint / test:all / smoke / bot-roles / build / browser — what exactly ran
Waiting for owner: …
```

Local environment on the owner's Mac (for any session): `source ~/StanSmay-CRM/tools/env.sh` puts node, gh, Postgres,
Redis on PATH; start/stop commands and the backup/deploy procedure are in `~/StanSmay-CRM/ПЕРЕДАЧА-ПРОЕКТА.md`.
