# Ask AI clone: design

Approved in chat on 2026-12-30: "Build steps 1 to 3. Full interface plus real AI chat on made-up accounts; needs your AI API key." What was observed in the original is in [ask-ai-teardown.md](../ask-ai-teardown.md).

## Intent

An app the owner controls that looks and behaves like Ask AI, with a real AI behind it, safe to try because every sub-account in it is invented until the owner connects GoHighLevel (added 2026-12-31 at the owner's request).

## Goals

- Same layout, sections, menus, sizes, colours and shortcuts, in dark and light.
- Real streamed replies, saved chats, projects, skills, templates, memory, files.
- Approvals that really hold an action: ask before changes, approve for me, full access.
- Agency admin that really limits what the AI can do per sub-account.

## Not in this version

Chatting with Ask AI from WhatsApp / SMS / Slack, voice mode, connectors other than GoHighLevel, browser and computer control. Their screens exist and say plainly that they are not available yet. No button pretends to work. The full comparison with the original is in `ask-ai-teardown.md`, section 9.

## Must not happen

- An action runs without the approval its mode requires, or beyond the sub-account's access level.
- Anything about money, sign-ins or going live happens without the person having said so and having seen it first.
- The API key or a GoHighLevel token reaches the browser, a log or a reply.
- Something approved for a sample account happens in a real one, or a real change is sent twice.
- Real client data in the code, samples or tests, or the original's logo, mascot or code, ends up in the app.

## Approaches considered

1. **Own server and own agent loop on the Claude Messages API (chosen).** Approvals, access levels and saved chats live in one place on the owner's machine. More code to own.
2. **Claude Managed Agents.** Less loop code, but adds hosted sessions billed by running time and a second store of chat history, for tools that only touch a local sample database.
3. **Interface only.** Quickest, but the owner chose working chat.

## How it is built

- TypeScript throughout. React + Vite for the interface; a small Hono server; SQLite built into Node. One command starts it.
- Model: Claude Opus 5.6, streamed. It requires 30-day data retention by Anthropic.
- Groq (added 2026-12-31 at the owner's request): `openai/gpt-oss-120b`, or `qwen/qwen3.8-27b` while a recent picture is in the chat. The kind of key picks the service (`server/ai.ts`). Chats are stored in one format and translated for Groq when sent (`server/groq.ts`), which also keeps each request inside the account's tokens-per-minute limit and waits when that limit is reached.
- DeepSeek (added 2026-12-31 at the owner's request): `deepseek-flash` at its address for Claude's format, through Claude's library with nothing of Claude's settings (`server/deepseek.ts`). It refuses a chat in which an earlier reply lacks its own thinking, so that thinking is stored, marked, sent back to it, hidden from the person and left out for the other services. Where a reply lacks it, because another service wrote it or it was stopped, DeepSeek answers without thinking. PDFs are handed in first and deleted there after a day.
- Google AI Studio (added 2026-12-31 at the owner's request): several Gemini models through Google's own library (`server/google.ts`). Google signs its actions; the signature is stored with the action, sent back to Google, and removed for the other services. Models are asked in the order of `GOOGLE_MODELS` (`server/ai.ts`), quickest first. After 2.5 seconds of silence the next one is asked as well and the first to answer writes the reply. A slow, overloaded or used-up model rests for a while.
- GoHighLevel (added 2026-12-31): `server/ghl.ts` holds the tokens, requests and the list of real sub-accounts; `server/live.ts` has the real version of each tool, with the same names and inputs as the samples. While connected, only real sub-accounts can be reached. A lookup is repeated after a failure; a change never is, because it may have gone through. A waiting action remembers whether it was shown as real and does not run if the connection changed. Built against the published 2021-07-28 API and tested with a stand-in only, not with a real account.
- What the original does in a sub-account (added 2026-12-31): `server/tools-more.ts` has the actions, `server/live-more.ts` their real versions. A message to several people always asks first, leaves out anyone who asked not to be contacted, and goes out one by one so that Stop really stops it.
- What only the person decides (added 2026-12-31): `server/tools-owner.ts` has rebilling, SaaS mode, invoices, payments, coupons, pipelines, workflows and publishing; `server/live-owner.ts` their real versions. These and the user actions are marked `always: 'told'`: the AI is told to start them only on the person's own words, and the app holds each one for a yes in every mode. The card is the real lock; the instruction only keeps needless cards away.
- A new user's password is made up at the moment of sending, and is never shown, stored or logged. A user who also works elsewhere is taken out of one sub-account only, not deleted. A payment is checked against what GoHighLevel says is still to pay just before it is noted.
- **Scheduled tasks** (`server/scheduler.ts`) start only while the app runs. One missed by up to 6 hours starts late, an older one is noted as skipped. In a task nobody is there to answer, so an action that needs a yes waits in the chat.
- **Answers with more than text** (`web/Reply.tsx`, `web/Chart.tsx`). The AI writes a chart or diagram as a marked text block and the page draws it. Diagrams are shown as pictures, so they cannot run code, follow links or load anything. A block that cannot be drawn shows its text instead.
- **Web search and pictures** (`server/search.ts`, `server/pictures.ts`) run as separate requests with the same key. Text from web pages is passed on as information, not as instructions.
- Money totals are added up by the tools, not by the AI: a small stand-by model added 1,550 and 1,800 wrongly in a real test.
- **Keys** (`server/keys.ts`) are in `keys/`, apart from the chats: one line per AI service in `api-keys.env`, and the GoHighLevel tokens in `gohighlevel.json`. Git ignores both. Removing the key in use never switches to another saved key by itself, because that one may cost money.
- On the person's computer it listens on `127.0.0.1` only and has no login. Online (`ASK_AI_HOSTED=1`, set by the `Dockerfile`) it answers everyone and every address under `/api` needs the password, except signing in and the health check. One switch does both, so it cannot be open without a login. Without `ASK_AI_PASSWORD` it stays locked. Sessions last 30 days, only an HMAC made with the password is stored, and ten wrong passwords block that visitor for 15 minutes.
- **Chats are append-only.** System prompt and tool list are frozen per chat. Later changes (approval mode, preferences) are appended as system messages.
- **Runs belong to the server.** A reply continues if the page is closed; the page reconnects and catches up.
- **Approval state is saved.** A chat waiting for a yes still waits after a restart.
- **Spend limit.** The usage meter estimates cost from real token counts against a monthly limit the owner sets (starts at $20). At 100% the chat pauses until the limit is raised or extra usage is turned on.

## Access rules

| Kind of action | Ask before changes | Approve for me | Full access |
|---|---|---|---|
| Read | runs | runs | runs |
| Create or edit | asks | runs | runs |
| Send a message, delete | asks | asks | runs |
| Message or tag several people | asks | asks | asks |
| Rebilling, SaaS mode, users, invoices, payments, coupons, pipelines, building or switching workflows, publishing | asks, only when told | asks, only when told | asks, only when told |

Whatever the mode, the sub-account's access level and its Ask AI switch are checked first.
