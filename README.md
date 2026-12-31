# Ask AI

An assistant for an agency. It starts with 12 made-up sample sub-accounts and works in your real GoHighLevel sub-accounts once you connect them. It runs on this computer only.

## Start it

Needs [Node](https://nodejs.org) 24 or newer. The first time:

    git clone https://github.com/marketingaivisions-debug/AskAi.git
    cd AskAi
    npm install

Then, every time:

    npm start

Open http://localhost:4100. Add an API key in Settings, under AI connection. It is kept in the `keys` folder on your computer and is never uploaded: see [keys/README.md](keys/README.md).

| Key | Where to get it | What to expect |
|---|---|---|
| Google AI Studio (`AQ....` or `AIza...`) | https://aistudio.google.com/api-keys | Free plan with limits per minute and per day. Reads PDFs. On the free plan Google may use what you send to improve its products, so do not use real client details there. |
| Groq (`gsk_...`) | https://console.groq.com/keys | Free plan with limits per minute and per day. Shorter replies, long chats leave out their oldest messages, no PDFs. |
| Claude (`sk-ant-...`) | https://platform.claude.com/settings/keys | Paid by use. Longer chats and PDFs. |

## Connect GoHighLevel

Open Connectors, press Connect and follow the steps there. There are two kinds of token, both made in GoHighLevel under Settings > Private Integrations:

| Token | Made in | What Ask AI can do with it |
|---|---|---|
| Sub-account | That sub-account. Also needs its Location ID, from Settings > Business Profile. | Contacts, notes, tasks, deals, SMS and email (also later or to several people), appointments and free times, draft invoices, products, workflows, forms, and drafts for social posts, blogs and emails. When you say so: send or cancel invoices, record payments, discount codes, pipelines, building and switching workflows, publishing posts |
| Agency | The agency view | List all sub-accounts, change their details, create new ones, list their users. When you say so: SaaS mode, pausing a client, rebilling with your markup, and adding, changing or removing users |

- Everything is real from then on: messages reach people and changes are saved in GoHighLevel. Connecting sets approvals back to "Ask before changes".
- The samples are hidden while GoHighLevel is connected and come back when you disconnect.
- GoHighLevel only lets apps create sub-accounts on its $497 a month agency plan.
- **Only when you say so:** rebilling, SaaS mode, users, invoices, payments, discount codes, pipelines, workflows and publishing posts. A card shows what will happen and waits for your yes every time, also with full access and in scheduled tasks. One switch in Agency admin, under Capabilities, turns all of it off.
- SaaS mode and rebilling need the $497 a month plan and the SaaS permissions on the agency token. A client pays for rebilled use only once their card is on file. GoHighLevel does not tell apps the current rebilling settings, so Ask AI only knows what was set from here.
- GoHighLevel lets apps build workflows in chosen sub-accounts only. Elsewhere Ask AI says so.
- A new user gets no invitation from here: tell them to press "Forgot password" on the sign-in page to choose a password.
- Not done from here: charging a card, refunds, buying phone numbers, moving a client to another plan, changing the steps of an existing workflow, and posts with a picture. Ask AI says where to do those in GoHighLevel.
- Deleting contacts or deals needs the Builder access level, set per sub-account in Agency admin.

## Practice mode

`npm run preview` opens a copy at http://localhost:4101 with scripted replies and throwaway data. It needs no key and costs nothing.
Try "add a contact", "show the pipeline", "do two things", "show me charts", "make a plan", "ask me a question", "make files", "search the web", "text everyone", "do this every morning", "turn on rebilling", "pause a client", "build a workflow" or "add staff".
To practise with GoHighLevel, connect the made-up tokens from `test/fake-ghl.ts`, then try "show my real accounts", "text priya" or "make a new account".

## Good to know

- There is no sign-in. The app only answers this computer. Do not put it online as it is.
- Chats, files and settings are in the `data` folder, API keys and GoHighLevel tokens in the `keys` folder. Both stay on your computer and are not in this repository. Do not share them. Deleting `data` starts over.
- Scheduled tasks start by themselves only while the app is running.
- Web search needs a Google or Claude key, and pictures need a Google key. Google may ask for billing to be turned on for them.
- With a Google key, choose the model in Settings, under AI connection. Automatic uses the quickest one. When it is silent for 2.5 seconds, overloaded or out of its free limit, another one answers.
- To use another Groq or Claude model, set `ASK_AI_GROQ_MODEL` or `ASK_AI_MODEL` before starting.
- `npm test` runs the checks against a stand-in AI and a stand-in GoHighLevel, so it is free and touches nothing real.

More: `docs/design.md` for how it works, `ask-ai-teardown.md` for what the original does.
