# Ask AI (agency view) teardown

Observed on 2026-12-30 in the signed-in agency account, by looking at the page and measuring it in the browser. No source code was copied. Real client account names are left out on purpose.

## 1. Layout

Measured at 1440 x 900. Left to right:

| Part | Width | Background | Notes |
|---|---|---|---|
| Platform menu (not part of Ask AI) | 325px | light | The surrounding product's own navigation |
| Icon rail | 63px | `#121214` | Always visible, 36px round buttons, 40px apart, active button `#222225` |
| Section sidebar | 264px | `#0C0C0D` | Can be collapsed; contents change per section |
| Main area | the rest | `#121214` | Page content |

Rail, top to bottom: logo (turns into the open-sidebar button), Home, Projects, Templates, Scheduled, Assets, Skills, Connectors, Channels, Archived. Pinned to the bottom: Notifications, Agency admin, Settings (avatar).

Below roughly 600px of page width the approvals button shrinks to its icon and the placeholder wraps to two lines.

## 2. Visual values (dark theme)

| Item | Value |
|---|---|
| Font | Inter |
| Main text | `#F5F5F7` |
| Icons and secondary text | `#B5B5BA` |
| Blue accent (send and voice button) | `#0A84FF` |
| Home heading | 28px / 38px, weight 550 |
| Page title | 24px / 32px, weight 600 |
| Sidebar title, empty-state title | 16px / 24px, weight 600 |
| Buttons and inputs | 14px, 32px high, 8px corners |
| Main button | `#F5F5F7` background, `#222225` text |
| Search field | `#1C1C1E` background, 280px wide |
| Message box | 760px wide, 135px high, `#1E1E21`, 1px `#2E2E32` border, 24px corners, 12px padding, shadow `0 8px 24px -8px rgba(0,0,0,.6)` |

## 3. Home and the message box

- Heading "What's on your mind, {first name}?", centred, message box under it, then "Ask AI can make mistakes. Check important info."
- Placeholder: "Ask anything, or type @ to bring in a sub-account".
- **Plus menu:** Add files or photos (Ctrl+U), Use a skill (`/`), Connectors. The last two open submenus.
- **Approvals menu:** "How should Ask AI actions be approved?"
  - Ask before changes (default): asks before editing contacts, sending messages or running workflows.
  - Approve for me: asks only before deleting, payments or sending messages.
  - Full access (amber): never asks, within the user's permissions.
- **Dictate** button.
- **Usage meter:** percentage; opens a card with plan status, monthly bar, reset date and an extra-usage button. Red at 100%.
- **Round blue button:** voice mode when the box is empty, send arrow once there is text.
- Typing `/` opens a small command list above the box.

## 4. Sections

Each section has its own address: `?view=projects`, `?view=settings&section=memory` and so on. The browser tab title changes too.

| Section | Sidebar | Main area |
|---|---|---|
| Home | New chat, Recents (sortable), search, empty state "Start your first AI chat" | Message box |
| Projects | Project list | Search, tabs Your projects / Archived, New project. Form: name, goal, Cancel / Create project |
| Templates | none | Search, filter chips with counts (All, Saas, Users, Settings), 3-column list of ready-made prompts |
| Scheduled | New task, Upcoming | Search, New task, three suggestions: Daily brief, Weekly pipeline review, Unanswered conversations check |
| Assets | none | Search, Grid / List switch, tabs All / Images / Videos / Audio / Files with counts |
| Skills | Active skills | Search, Create skill menu: Create with Ask AI, Upload a skill (.md), Write skill instructions |
| Connectors | Connected apps | Search, chips All / Connected, cards with status badge |
| Channels | Dispatch conversations | Cards: WhatsApp, SMS / Phone, Slack (coming soon); View Dispatch sessions |
| Archived | none | Search, archived chats, restore |
| Notifications | Replaces the sidebar; chips All / Scheduled / Chats | Current page stays in view |

**New scheduled task** is a full page: title, description, prompt with "Start from" suggestions; on the right, repeat, time, time zone, optional end date, next four runs, a notify-on-failure switch, and "Runs as {user}, with your access".

**Search** (Ctrl+K) is a dialog with a chat search field and New chat.

## 5. Agency admin

- **Sub-accounts:** searchable table with users, default access level, Ask AI on/off switch and capabilities per account; bulk edit and history.
- **Roles & permissions:** three built-in levels: Assistant (read only), Operator (read and write), Builder (read, write and delete). Filter chips, New level, Customize.
- **Capabilities:** switches for Browser control, Dispatch, Computer.

## 6. Settings

- **General:** theme (System, Light, Dark), motion, five palettes, ten signal colours plus Custom, voice button colour, text size, density, show steps while working.
- **Personalization:** name, role, about your business, custom instructions (1,500 characters).
- **Memory:** on/off, saved memories, search, add, import from another AI.
- **Notifications:** background run finishes, needs your input, scheduled task results.
- **Data controls:** archived chats, page context switch, delete all chats.
- **Keyboard shortcuts:** Ctrl+/ shortcuts, Ctrl+Shift+O new chat, Ctrl+K search, Ctrl+Shift+S chat history, Ctrl+Shift+, settings, Ctrl+Shift+Backspace delete chat, Shift+Esc message box, Ctrl+. Work panel. The list continues below this; the "Message box" group was not recorded.

## 7. Not observed

- **A live conversation.** The account is at 100% usage and paused until Jan 1, 5:30 AM. Reply streaming, the steps display, approval cards, question cards and the Work panel are known only from labels in the settings.
- Voice mode and dictation.
- The light theme, the filter menus, and the Bulk edit, History, New level and Customize screens.
- Anything on the server: which AI model it uses, its instructions, and how it reads or changes account data. None of that is visible from the browser.

## 8. Inside a sub-account

Looked at on 2026-12-31 in a sub-account that already existed, without creating or changing anything, and read up in GoHighLevel's help pages. It answers to the same chat, but works on that one business.

**What looks different.** The side bar has Home, Projects, Templates, Scheduled, Skills, Connectors, Channels, Archived, Notifications and Settings. Agency admin and Assets are missing. The message box says you can bring in a contact, deal or invoice with `@`. There are 76 templates in 9 groups instead of the agency's 6. A banner says Ask AI is off for the users of a sub-account until the agency turns it on.

**What it can do there**, by area ([overview](https://help.gohighlevel.com/support/solutions/articles/155000005327-ask-ai-assistant)):

| Area | Actions |
|---|---|
| Contacts | Find, create, change, delete; tags, notes, tasks, followers; add to a workflow |
| Conversations | Write, send, schedule and cancel messages; log calls; bulk SMS and email after confirming who gets them |
| Deals | Create, move, change status; pipelines |
| Calendar | Book, change, block time, look up free times |
| Money | Invoices, estimates, coupons, products, prices, collections |
| Marketing | Social posts, blog posts, email templates, forms and surveys with their answers, trigger links, funnel lists, ads, reviews |
| Set-up | Custom fields and values, media, knowledge bases, brand voice, phone numbers, AI agents |
| General | How-to answers, web search with sources, pictures, research |

**What it says it cannot do:** the website builder, campaigns, affiliate manager, listings, chat widget and phone menus. Its pages disagree on whether it can build workflows.

**How it answers.** Tables, five kinds of charts, question cards, to-do lists, text blocks with a copy button, diagrams, pictures, search results with sources, approval cards and error notes ([answers](https://help.gohighlevel.com/support/solutions/articles/155000007812)). A Work panel shows the steps, files and sources. Word and Excel files can be previewed and downloaded.

**Around the chat.** Projects with instructions, files and their own memory ([projects](https://help.gohighlevel.com/support/solutions/articles/155000009329)); skills that are picked with `/` or by themselves, and connectors ([skills](https://help.gohighlevel.com/support/solutions/articles/155000008434)); scheduled tasks with a run history ([tasks](https://help.gohighlevel.com/support/solutions/articles/155000007966)); templates that ask first, show a summary and then act ([templates](https://help.gohighlevel.com/support/solutions/articles/155000008297)); saved memories ([memory](https://help.gohighlevel.com/support/solutions/articles/155000008947)); access levels per area ([access](https://help.gohighlevel.com/support/solutions/articles/155000009883)); voice mode ([voice](https://help.gohighlevel.com/support/solutions/articles/155000008022)); knowing which page you are on ([page context](https://help.gohighlevel.com/support/solutions/articles/155000008754)); a computer in the cloud ([computer](https://help.gohighlevel.com/support/solutions/articles/155000009454)).

**What it costs.** Included for agency users. A sub-account's users need an AI Employee plan or pay per use ([prices](https://help.gohighlevel.com/support/solutions/articles/155000006652)). The help page gives examples of $0.70 to $2.93 for one session ([examples](https://help.gohighlevel.com/support/solutions/articles/155000007818)).

## 9. The original and this app side by side

| Feature | GoHighLevel's Ask AI | This app |
|---|---|---|
| Chat, approvals, access levels, memory, skills, projects | Yes | Yes |
| `@` for contacts, deals and invoices | Yes | Yes, across all sub-accounts |
| Question cards | Yes | Yes |
| Charts (bar, line, pie, funnel, radar) | Yes | Yes, with a table behind each one |
| Diagrams, to-do lists, text with a copy button | Yes | Yes |
| Word and Excel files with preview | Yes | Yes |
| Web search with sources | Yes | Yes, with a Google or Claude key |
| Pictures | Make and edit | Make, with a Google key |
| Scheduled tasks with run history | Yes | Yes, while the app is running on this computer |
| Contacts, tasks, deals, calendar, conversations | Yes | Yes |
| Scheduled messages, bulk messages and tags | Yes | Yes; bulk messages always ask first |
| Workflows: list, add or remove a contact | Yes | Yes |
| Workflows: build, switch on or off | Its pages disagree | Yes, when told, where GoHighLevel allows apps to |
| Rebilling, SaaS mode, pausing a client | Not mentioned in the pages we read | Yes, when told |
| Social, blog and email drafts; forms and surveys; funnels; trigger links | Yes | Drafts, answers and lists; publishes text posts when told |
| Products, prices, custom values | Yes | Yes |
| Templates | 76 for a sub-account, 6 for the agency | 63, in our own words |
| Voice mode, page context, cloud computer, browser control | Yes | No |
| WhatsApp, SMS or Slack as a way to talk to it | Partly | No |
| Coupons, pipelines | Yes | Yes, when told |
| Sending invoices, recording payments, changing users | Partly | Yes, when told |
| Charging a card, refunds | Not clear from the pages we read | No: GoHighLevel has no published way for apps to do it |
| Phone numbers, ads, reviews, courses, AI agents, media library | Yes | No |
