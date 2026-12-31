# Ask AI

An assistant for an agency. It starts with 12 made-up sample sub-accounts and works in your real GoHighLevel sub-accounts once you connect them. It runs on your own computer, or online behind a password.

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
| DeepSeek (`sk-...`) | https://platform.deepseek.com/api_keys | Paid by use at low prices, from credit you add first. Everything in the app works except making pictures. From a PDF it gets the words, not the pictures or charts. Its [privacy policy](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html) says it keeps data in China and may use it to improve its AI, so check that your clients agree before you use their details. |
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

## Work in one sub-account

Ask AI works at two levels. In the agency view it reaches every sub-account you left switched on. In a sub-account it stays in that one: chats, scheduled tasks and the @ picker cannot reach any other, and the app checks that itself for every action, with full access too.

- Pick one with "Working in the whole agency" on the start page, or with Open in Agency admin. The bar at the top always says which one you are in.
- If the sub-account has no token yet, "Connect it" on its start page asks for the token only.
- To open it from GoHighLevel, make one Custom Menu Link (agency view, Settings > Custom Menu Links) with the address of your online copy and `/?account={{location.id}}` behind it, on the sub-account sidebar, in a new browser tab. The Connectors page has the link ready to copy.
- There is one password, and it opens the whole agency. The link does not let clients in by itself, so do not give them the password.

## Put it online with Railway

The `Dockerfile` has everything Railway needs. In [Railway](https://railway.com):

1. Make a project from this GitHub repository. Every push to `main` then puts the new version online.
2. Add a volume to the service, mounted at `/data`. Chats, files, settings and keys are kept there. Without it they are lost with every new version.
3. Under Variables, add `ASK_AI_PASSWORD`, at least 12 characters. The app stays locked until it is there. Changing it signs every device out.
4. Also add `TZ`, your time zone, such as `Asia/Kolkata`. Scheduled tasks use that clock.
5. Under Settings, make a public domain, open it and sign in. Then add your API key in the app, in Settings under AI connection.
6. Under Settings, set the health check path to `/api/health`, so a version that does not start is never used.

- The copy online and the one on your computer are separate: each has its own chats, settings and keys.
- Everyone with the password sees and can do everything, also in GoHighLevel. Give it only to people you trust with that.
- Run one copy of the service, not several: they cannot share the volume.
- On another host, set `ASK_AI_HOSTED=1` (the `Dockerfile` does), use HTTPS, and let the host set `x-real-ip` to the visitor's address, which the limit on wrong passwords uses.

## Practice mode

`npm run preview` opens a copy at http://localhost:4101 with scripted replies and throwaway data. It needs no key and costs nothing.
Try "add a contact", "show the pipeline", "do two things", "show me charts", "make a plan", "ask me a question", "make files", "search the web", "text everyone", "do this every morning", "turn on rebilling", "pause a client", "build a workflow" or "add staff".
To practise with GoHighLevel, connect the made-up tokens from `test/fake-ghl.ts`, then try "show my real accounts", "text priya" or "make a new account".

## Good to know

- On your own computer there is no sign-in, because the app only answers that computer. Online there always is one.
- Chats, files and settings are in the `data` folder, API keys and GoHighLevel tokens in the `keys` folder. Both stay on your computer and are not in this repository. Do not share them. Deleting `data` starts over.
- Scheduled tasks start by themselves only while the app is running. Online, that is always.
- Web search needs a Google, DeepSeek or Claude key, and pictures need a Google key. Google may ask for billing to be turned on for them.
- With a Google key, choose the model in Settings, under AI connection. Automatic uses the quickest one. When it is silent for 2.5 seconds, overloaded or out of its free limit, another one answers.
- To use another Groq or Claude model, set `ASK_AI_GROQ_MODEL` or `ASK_AI_MODEL` before starting.
- `npm test` runs the checks against a stand-in AI and a stand-in GoHighLevel, so it is free and touches nothing real.

More: `docs/design.md` for how it works, `ask-ai-teardown.md` for what the original does.
