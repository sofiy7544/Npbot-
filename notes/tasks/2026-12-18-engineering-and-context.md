# Engineering cleanup + context organisation (owner's prompts sent via the bot, 18.12.2026)
Goal: audit fixes, conservative reorganisation (no behaviour change), compact layered AI instructions.
Done (local, branch dev/stansmay-crm, after live 5b88559): Mono confirmPaid + once per invoice; TTN lock/NP code 3/
per-TTN customer DM/Posta fallback/text-order TTN → Posta; silent catches logged; shared esc/route-helpers/text-similarity/
kyiv-time; legacy → src/legacy; crm-routes split; dead exports removed; tests type-checked; CLAUDE.md layered per folder.
Decisions: see notes/DECISIONS.md 8–9.
Deployed 18.12.2026 22:27 (60d9130, backup predeploy7). Left to do: owner decisions — public repo history with real phones, legacy parser port,
unused site files, partial-prepayment pay link, CI.
Checks passed: lint 0 errors; test:all; smoke 26/26; bot-roles 32/32; build; local server smoke of CRM routes.
