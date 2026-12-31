# Ask AI clone: build plan

Spec: [design.md](design.md). Built in one session, in this order.

| # | Piece | Files | Proven by |
|---|---|---|---|
| 1 | Storage and sample accounts | `server/db.ts`, `server/seed.ts`, `server/accounts.ts` | `test/tools.test.ts` |
| 2 | Tools, risk and access rules | `server/tools.ts` | `test/tools.test.ts` |
| 3 | AI loop, approvals, streaming | `server/ai.ts`, `server/chats.ts`, `server/agent.ts` | `test/agent.test.ts` against a fake AI server |
| 4 | HTTP routes | `server/app.ts`, `server/index.ts` | `test/agent.test.ts` |
| 5 | Shell, home, message box, chat | `web/` | browser check |
| 6 | Sections, settings, admin | `web/sections/` | browser check |
| 7 | Side-by-side check with the original | | measurements and screenshots |

## Review focus

Situations most likely to bite, each with a test:

1. The app closes while an action is waiting or running: the chat must still accept the next message.
2. The person types a new message instead of answering an approval: the action counts as declined and never runs.
3. Approve is clicked twice: the action runs once.
4. The key is missing or wrong: a clear message, and the typed text is not lost.
5. A sub-account has Ask AI switched off after a chat started: the next action on it is refused.
