# Social Engine and Social Browser

The browser helper itself is `server/src/helper/` (runs on the manager's Mac).

## Notes (moved from the root CLAUDE.md, 18.12.2026)

**Social Engine** (`notes/social-engine/`): no Meta app needed, no unofficial libraries (audit in `github-audit.md`). Pure
`domain/social.ts` — capability matrix (AVAILABLE only with evidence: an automatic message in the last 30 days; manual
messages never count), handle normalization, match scoring (auto-link only a single ≥ 0.9 match). `social/SocialService.ts`,
routes `/api/crm/social/{capabilities,intake/preview,intake}` (owner + managers). Manual dialogs are `Conversation.externalThreadId
= "manual:<handle>"`, aiEnabled false, followUpAt set: `ConversationService.sendToCustomer` NEVER sends to them — non-manager
authors get `channel.manual_only`, a manager reply is only recorded (`meta.sentManually`). Test: `npm run test:social`.

**Social Browser** (`notes/social-browser/`): human-operated browser workspaces for Instagram / Facebook / Threads. The browser
runs ONLY on the manager's Mac — the local helper `server/src/helper/` (`npm run helper -- pair <CRM url>`, then `npm run helper`;
playwright-core is a devDependency, never loaded by the server) polls `/api/helper/*` with its own token (`shp_…`, stored as sha256 in
`SocialHelper`). One Chrome profile per account (`profiles/<uuid>`, chmod 700, Keychain encryption kept: `--use-mock-keychain` and
`--password-store=basic` are removed). No stealth, no CAPTCHA solving, no auto-login, no sending, no cookies to the server.
Pure rules `domain/social-browser.ts` (`detectState`: AUTHENTICATED only when the page shows THIS account's profile link; official
https domains only). `social/SocialBrowserService.ts` — accounts, command queue (claimed exactly once, account bound to the first helper,
TTL 2 min), journal `SocialAccountEvent`. Routes `presentation/http/social-browser-routes.ts`; create/rename/delete accounts and helpers
are owner-only. Delete = helper wipes the profile first. Migration `9z_social_browser`. Test: `npm run test:social-browser` (real Chrome, headless).
