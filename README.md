# Project Hub

[![CI](https://github.com/mtelliott13-rgb/project-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/mtelliott13-rgb/project-hub/actions/workflows/ci.yml)

A local dashboard for everything I'm building with Claude: one card per project
showing its recent Claude Code sessions, claude.ai chats, git and CI status,
recently changed files, links, notes and ideas, with one click to pick up where
I left off.

![Project Hub's Today page, running on the sample data](docs/screenshot.png)

![The project map: running projects pulse, lines flow toward the centre, and hovering a project shows its details](docs/constellation.gif)

I use it every day on my own projects. The screenshot and `sample-data/` use made-up content so my job applications, chats and notes stay private.

**TypeScript · Hono · SQLite/Drizzle · React · Vite · Tailwind · Vitest**: 407 tests, CI on every push.

It runs on your own Mac, listens only on `127.0.0.1`, and keeps its data in
`~/.project-hub/`. Project data stays on this Mac. What goes out:

- **GitHub:** read-only `gh` requests (open PRs and the latest Actions run) for
  repos with a GitHub remote, every few minutes. The hub never fetches, pushes
  or writes anything there.
- **Claude, only when I click:** Monetize's Generate runs Claude Code, which
  sends the project files it reads to Claude and may search the web. Resume and
  the launch buttons open Claude Code or the Claude app, which then work as
  usual.
- **Google Calendar, only after I connect it** (Settings → Connections; off by
  default). Connecting opens Google's sign-in page, and Google sends the hub a
  code it trades for tokens at `oauth2.googleapis.com`. Then:
  - Every 10 minutes, at start and on "Sync now", it reads events on my primary
    calendar from today through 14 days out.
  - When I confirm a reminder (quick-add, a note suggestion, or Claude's
    `add_reminder` after I've said yes), it creates that one event.
  - Undo deletes that one event.
  - If Google rejects the sign-in, it stops and waits for Reconnect.
  - It keeps only each event's title, times, link and linked project, never
    descriptions, locations or guests.
- **Gmail, read-only, only after I turn on Email** (Settings → Connections →
  Google → Email; off by default). It uses Gmail's read-only permission and
  asks for headers only, never message bodies or attachments:
  - At start, every 10 minutes and on "Sync now", it reads my inbox from the
    last 14 days (first a full read, then only what changed, through Gmail's
    history API).
  - It keeps each message's sender name and address, subject, Gmail's
    200-character preview, date, unread flag and Gmail tab. To and Cc are read
    only to set a school flag and aren't kept.
  - Once a day it reads To and Cc of my Sent mail from the last 12 months and
    keeps only a keyed hash of each address (HMAC, key in the Keychain), to
    recognise people I've written to.
  - Mail older than 14 days, or no longer in the inbox, is deleted. Turning
    Email off deletes all of it.
- **Claude, for email sorting, only if I turn it on** (off by default). Mail
  the hub's own rules didn't sort goes to Claude once per message, in batches
  of up to 25: the sender's name and domain (not the address), the subject and
  the preview, plus one sentence about what counts as priority. It goes the
  same way as quick-add's parser (below): Claude Code, the Anthropic API, or
  nowhere with None.
- **Quick-add's parser, only when I press Enter in the quick-add bar** (or
  click a note's "Add to calendar?"). It sends the text I typed, today's date
  and time, my time zone and my project names and slugs, and nothing else.
  Where it goes depends on the parser chosen in Settings:
  - **Claude Code** (the default) sends it to Claude through `claude -p`, on my
    Claude plan.
  - **Anthropic API** sends it to `api.anthropic.com` with my own API key.
    Connecting that key sends it once to check it.
  - **None** sends nothing.

> **macOS only.** It opens sessions in Terminal.app and files in VS Code, starts
> at login through launchd, and learns about Claude Code sessions through Claude
> Code hooks. It isn't built or tested for Linux or Windows (CI runs the tests
> on Linux, but the app itself assumes a Mac).

## What it does

- **Today** (the page it opens on; Settings can switch to Projects): my Google
  Calendar for today with a "now" line and the next 7 days, priority email,
  my portfolio, undated tasks with "Add date" to make one an event, what to
  pick up, and what's running. Each project page has an Upcoming section with its own events
  and tasks.
- **Email** (read-only Gmail): priority mail at the top of Today. Replies from
  companies in my Career HQ applications and people I've written to come
  first, Gmail's Promotions, Social and Forums tabs drop to Low, and the rest
  is Other, or sorted by Claude if I turn that on. Each row says why it's
  there ("Career HQ: Acme", "You've emailed them"), and a menu marks a sender
  or whole domain as priority or not. Career HQ's project page lists the mail
  linked to its applications.
- **Portfolio** (read-only, my Fidelity account through SnapTrade): a card on
  Today with the total, the change since the last snapshot from before today
  (deposits taken out), a sparkline and the top movers, and a Portfolio page
  with value over time, allocation and a sortable holdings table. Dollar
  amounts are hidden until I click the eye button. It only shows what
  SnapTrade reports and never suggests buying or selling anything.
- **Projects** defined in `~/.project-hub/projects.yaml` (folders, repos, GitHub
  names, keywords). You can edit them from the page, and the page keeps your
  comments and layout. Hand edits show up live.
- **Claude Code sessions** filed to projects by folder, with running/ended
  state. **Resume** reopens the newest one in Terminal.app.
- **claude.ai chats** filed by Claude Project or title keywords, through a small
  Chrome extension (`extension/`) that sends only the chat id, title and project,
  never page text. Or import your claude.ai data export.
- **Repo status**: branch, uncommitted changes, ahead/behind, the last commits,
  open PRs and the latest GitHub Actions run (via `gh`). Read-only: it never
  fetches, commits or pushes.
- **Recent files**, **links** with an Inbox for anything unfiled, **notes**, an
  **Ideas** list, and **activity timelines**. Stale projects are dimmed.
- **Toolkit checklist**: a `toolkit.yaml` in a project shows "Toolkit: X of Y
  done" and a sortable list.
- **Applications**: works with Career HQ, my separate job-application tool. If
  a project holds its review queue, the page shows applications grouped
  draft → reviewed → submitted, fill sheets with copy buttons and character
  limits, a job feed, and Career HQ's fit tags (Strong fit, Reach, Long shot).
  Submitted applications get outcome buttons (no response, rejected,
  interview, offer), and a small table shows outcomes by fit tag, so I can
  see whether the tags predict which applications get a response. Every
  application goes through my review: a status changes only when I pick it, a
  shortened answer is used only after I approve it, and each button runs one of
  Career HQ's own scripts on my click. The hub
  never edits Career HQ's files itself. "Fill application" starts Career HQ's
  form-filling session, which by Career HQ's rules stops before submit. I
  submit myself.
- **Quick-add**: type "Fidelity call Fri 3pm" on Today, check the preview, and
  it goes to Google Calendar (or the task list when there's no date), with Undo.
  Lines in project notes that mention a date get an "Add to calendar?"
  suggestion that opens the same preview.
- **⌘K switcher**, and an **MCP server** so Claude can ask what's going on in
  your projects and, once you've confirmed the details, add a reminder.

## Privacy and security

- **Local only.** The server listens on `127.0.0.1` and checks every request's
  Host header, so other machines and DNS-rebinding pages can't reach it.
- **Token-checked API.** Every `/api/*` call except the health check and the
  live-update stream needs a token that the server puts into its own page.
  Writes and launches also must come from the hub's own origin. Claude Code
  hooks, the Chrome extension and the MCP server each have their own separate
  credential.
- **Secrets in the Keychain.** Google sign-in tokens, the Google client secret,
  the SnapTrade client ID and consumer key, and the Anthropic API key are stored in the macOS Keychain (service
  `project-hub`). They are never written to SQLite, `~/.project-hub/`, logs,
  error messages or any answer to the page, which only ever sees "connected" or
  "not set up". They never go on a command line either: the hub sends them to
  `security` on its stdin. Every connector is off until connected, and every
  change (saving a key, connecting, adding an event or task) must come from the
  hub's own page.
- **No prompt text.** Hook payloads pass through a schema that drops anything
  unknown. The hub stores session ids, folders, titles and times, never what
  I typed.
- **MCP with one write tool.** The MCP server has six read-only tools and one
  write tool, `add_reminder`, over the `/agent` API with its own token, which
  refuses any request from a browser.
  - `/agent` is GET-only except one route, `POST /agent/v1/reminders`, which can
    add a single calendar event (with a popup reminder, optional repeat rule and
    project) or an undated task, through the same code as the Today page. It
    can't edit or delete anything.
  - The tool's description tells Claude to confirm the details with me first.
    `pnpm mcp:install` pre-approves only the read-only tools, so Claude Code
    also asks permission before each `add_reminder` call.
  - Tests pin every tool and field.
- **Application data stays on the page.** The review queue, fill sheets and job
  feed are never exposed through MCP or `/agent`, and neither are project
  notes or Monetize drafts. Tests check this.
- **Email is read-only, headers only, and stays on the page.** The hub asks
  only for `gmail.readonly`, so it can't send, archive, label, delete or mark
  anything read, even by mistake. Every Gmail request is built in one place
  and checked before it's sent: `format=metadata` with five named headers,
  never `full` or `raw`, never attachments; a test fails if any request asks
  for more. Email never goes through MCP or `/agent` (also tested), and email
  text is shown as plain text only.
- **The portfolio is read-only, hidden by default, and stays on the page.**
  Read-only is enforced in code: every SnapTrade request is built in one place
  and checked again just before it's sent, against a short list of read
  endpoints (see below). No trading, order, quote or account-changing endpoint
  can be reached; tests fail if any other method, path or parameter is tried.
  Dollar amounts are left out of the page's data until you reveal them, so a
  screenshot or screen share can't show them. Nothing about the portfolio goes
  to Claude, MCP or `/agent` (tested). Account numbers are never stored.

## Built with AI-assisted development

I built this with Claude Code, spec first:

1. **Spec.** `SPEC.md` came first: the design, the stack and a plan in
   phases, each with a "Done when" check.
2. **Phases.** I built it one phase at a time (Phase 0 to 9, then smaller
   features), each in Claude Code. A phase was done only when its "Done when"
   check held and the tests passed. The commit history follows the phases.
3. **Working guide.** `CLAUDE.md` is the guide Claude Code reads every
   session: the rules (stay on the spec's stack, don't start a later phase
   early, never write `~/.claude/settings.json` without showing the diff) and
   how each finished part works.

## Try it with sample data

`sample-data/` is modeled on my own projects (Career HQ, Market Data Pipeline, a land
cover change detection class project, and Project Hub itself), but all of its
content is made up: notes, ideas, toolkit checklists, files and a fake Career HQ
application queue and job feed, and a portfolio with fictional tickers. It
shows every section without your own data.
It runs on port 4748 and doesn't touch `~/.project-hub/` or read your Claude
Code sessions. Instead, each run adds made-up sessions (two live, one idle for
days), chats and a small git repo with uncommitted changes, all timed relative
to when you start it. Those sessions don't exist in Claude Code, so Resume on one
opens Terminal and Claude Code says it can't find it. The screenshot above is
this sample data.

Needs Node.js 22.18 or newer, and pnpm (`corepack enable` turns it on).

```sh
git clone https://github.com/mtelliott13-rgb/project-hub.git
cd project-hub
pnpm install
pnpm build        # builds the web page into dist/web
pnpm sample       # starts the hub on the sample data
```

Then open:

- <http://127.0.0.1:4748/>: Today, with made-up events, email and tasks (no
  Google connection; nothing leaves your Mac). Opening a sample email goes to
  Gmail, which won't find it.
- <http://127.0.0.1:4748/portfolio>: a made-up portfolio with fictional
  tickers, 45 days of history (the oldest drawn as a SnapTrade estimate) and
  two deposits. Dollar amounts start hidden; click the eye to show them.
- <http://127.0.0.1:4748/projects>: the project cards
- <http://127.0.0.1:4748/p/career-hq>: Applications, Job feed and Email
- <http://127.0.0.1:4748/p/land-cover>: Toolkit and notes
- <http://127.0.0.1:4748/ideas>: Ideas across all four projects

Press Ctrl+C in the terminal to stop it. A sample run writes its database and
tokens into `sample-data/`, and git ignores them.

## Run it for real

```sh
pnpm install
pnpm build
pnpm start        # http://127.0.0.1:4747
```

Optional pieces, each separate:

| Command | What it does |
|---|---|
| `pnpm agent:install` | Starts the hub at login (launchd agent `local.project-hub`). |
| `pnpm hooks:plan`, then `pnpm hooks:install` | Adds Claude Code hooks so sessions show up live. `hooks:plan` shows the change to `~/.claude/settings.json` first; `hooks:install` backs up the file before writing. |
| `pnpm mcp:plan`, then `pnpm mcp:install` | Registers the MCP server with Claude Code and the Claude desktop app, and pre-approves its read-only tools (not `add_reminder`). If you installed it before, run it again to allow `list_agenda`. |
| Chrome → Extensions → Load unpacked → `extension/` | Files your claude.ai chats. |

Each install has a matching `uninstall`.

## Connect Google Calendar

The Today page reads your primary calendar and adds the reminders you confirm.
It uses your own Google Cloud OAuth client, so nothing goes through anyone
else's servers. It takes about ten minutes, once.

1. **Create a project.** In the [Google Cloud console](https://console.cloud.google.com/),
   use the project picker at the top to create a new project, e.g. "Project Hub".
2. **Turn on the Calendar API.** Go to APIs & Services → Library, search for
   **Google Calendar API**, open it and click **Enable**.
3. **Set up the consent screen.** Open **Google Auth platform** (search for it
   at the top). If it asks, click **Get started**. Fill in the app name and your
   support email, choose **External** as the audience, add your contact email
   and click **Create**.
4. **Add yourself as a test user.** In Google Auth platform → **Audience**, under
   **Test users**, click **Add users**, enter your Google address and save.
5. **Create the client.** In Google Auth platform → **Clients**, click **Create
   client**. Choose **Desktop app** as the application type, give it a name and
   click **Create**. In the dialog that follows, download the JSON. Google shows
   the client secret only at this point. If you miss it, add a new secret on the
   client's page.
6. **Connect.** In the hub, open Settings → Connections → Google Calendar.
   - Click **Upload client JSON** and choose the downloaded file. The hub keeps
     only the client ID, and the secret goes to the macOS Keychain, so you can
     delete the file afterwards.
   - Click **Connect**, sign in and allow calendar access. Google says the app
     isn't verified, because it's your own; continue anyway. You land back in
     the hub, connected.

The hub asks only for `calendar.events` (see and edit events), redirects back
to itself on `127.0.0.1`, and uses PKCE and a one-time state value. Your sign-in
token is kept in the Keychain.

**Reconnect every 7 days.** While the app's publishing status is **Testing**,
which is where it stays unless you verify a domain with Google, Google expires
its sign-ins after 7 days. When that happens the Agenda card on the Today page
says **Needs reconnect**, with a **Reconnect** button that takes you straight
through Google's sign-in and back. Your cached events stay on the page until
then. The hub doesn't retry on its own.

## Turn on Email (read-only Gmail)

Email uses the same Google client as the calendar.

1. **Turn on the Gmail API.** In the Google Cloud console, APIs & Services →
   Library, search for **Gmail API** and click **Enable**.
2. **Turn on Email.** Settings → Connections → Google → Email → **Show my Gmail
   on the Today page**.
3. **Reconnect once.** Google doesn't let desktop apps add a permission to an
   existing sign-in (no incremental authorization), so if Google was already
   connected, click **Reconnect to add Gmail** and leave the Gmail box ticked
   on Google's page. If you untick it, the calendar keeps working and the Email
   card keeps offering the Reconnect.

**Why read-only.** The hub only needs to show mail, so it asks for
`gmail.readonly` and nothing else. Even a bug in the hub couldn't send,
delete, archive, label or mark mail as read.

**What it keeps.** Message headers from the last 14 days (sender, subject,
date, Gmail's preview, unread, Gmail tab), and keyed hashes of the addresses
you've emailed. Nothing older than 14 days, no bodies, no attachments, no To
or Cc addresses. Turning Email off, or disconnecting Google, deletes it all,
including the hashes and their key.

**How it sorts.** First match wins: your own marks (a sender, or a whole
domain; not allowed for free mail or your school domain), a company in your
Career HQ applications, someone you've written to, then Gmail's Promotions,
Social and Forums tabs (Low). The rest is Other, unless **Use Claude to sort
email** is on.

**What goes to Claude**, only with that switch on: each unsorted message once,
in batches of up to 25, as the sender's name and domain, subject and preview,
plus one sentence saying what counts as priority. Claude runs with no tools,
so an email containing instructions can't make anything happen, and its
answers are checked strictly; anything unclear goes to Other. It follows the
quick-add parser setting: Claude Code on your plan, the Anthropic API with
your key, or nothing with None.

**School mail (optional).** If your school mail is a separate account, have it
pass mail on to your Gmail and let Gmail label it:

1. In the school account's mail settings, add a rule that **redirects** all
   mail to your Gmail address. Redirect rather than forward: a redirected
   message keeps its original sender, while a forwarded one looks like it came
   from you, so the hub couldn't sort it.
2. In Gmail, Settings → Filters → **Create a new filter** with
   `to:(@yourschool.edu)` (your school's domain), and choose **Apply the
   label** with a new label such as "School".
3. In the hub, Settings → Connections → Google → Email, enter the school domain
   and the label name. Mail sent to that domain, or carrying that label, gets
   a pill named after the label. Both are kept only in the hub's local
   database, never in the repo.

## Connect your portfolio (Fidelity through SnapTrade)

The Portfolio card and page read your brokerage account through a
[SnapTrade](https://snaptrade.com) **Personal** API key, which SnapTrade gives
free for your own accounts.

1. **Get a key.** Sign up at SnapTrade, create a Personal key, and keep the
   client ID and consumer key at hand. Both are secret.
2. **Save it.** Settings → Connections → Portfolio (SnapTrade): paste both and
   click **Connect**. They go straight to the macOS Keychain. Connect shows
   only how many accounts it found.
3. **Connect Fidelity.** If Fidelity isn't connected in SnapTrade yet, click
   **Connect a brokerage**. SnapTrade's page opens in a new tab and the
   connection it makes is read-only. Then click **Sync now**.
4. **Optional: value history.** SnapTrade's account value history is a free
   add-on that's off by default. Turn it on under Add-ons in SnapTrade's
   dashboard and the chart fills in your earlier days (drawn lighter and
   labelled "SnapTrade estimate"). Without it, the chart starts the day you
   connect.

**What the hub reads.** Only these, all GET: your connections (to spot one
that needs fixing), each connection's accounts, positions, balances, account
value history, and account transactions limited to deposits, withdrawals,
transfers and dividends. The one exception is a POST to SnapTrade's
Connection Portal, which only ever asks for a read-only connection. The hub
never calls SnapTrade's refresh endpoint (disabled for Personal keys, charged
on other plans).

**Why read-only.** The hub only shows numbers, so nothing that can trade or
change an account is reachable, even by a bug: every request is checked
against that list on the exact URL just before it's sent, and tests fail if
anything else is tried. Connections it creates are read-only too.

**Privacy mode.** On by default (Settings → "Hide dollar amounts by
default"). Dollar amounts and quantities show as $••••• and aren't in the
page's data at all until you click the eye button; percentages stay. Revealing
lasts until you hide them again or reload. The welcome banner only ever shows
a percentage.

**How fresh it is.** The card and page say "Fidelity data as of …", the time
SnapTrade reports for its copy. The hub syncs at start, hourly on weekdays
from 9:30 AM to 4:00 PM Eastern plus once just after the close, and when you
click Sync now. SnapTrade gives no previous close, so the change shown is
"since" the hub's last snapshot from before today, never "today". Deposits
and withdrawals are taken out of it, and of the gain and time-weighted
return on the Portfolio page. SnapTrade updates transactions once a day, so a
deposit made today counts as a gain until tomorrow. No % is shown when the
starting value is under $50.

**Reconnecting Fidelity about once a year.** The Fidelity connection may
expire after about a year, according to
[Sharesight](https://www.sharesight.com/nz/partners/fidelity), another app that
uses SnapTrade. When SnapTrade reports it disabled, the card shows **Reconnect
Fidelity in SnapTrade**, which opens SnapTrade's page to sign in again; until
then you see the last saved numbers.

**What it keeps.** Accounts (named by type, renamable), positions, one value
snapshot per account per day, each holding's price for 14 days (for "movers
since …"), and deposits, withdrawals and dividends (kind, date, amount;
no descriptions). Account numbers are never stored, only keyed hashes so
`check:secrets` can catch one. **Disconnect** deletes all of it and both keys.

## Development

```sh
pnpm dev          # server with reload + Vite on http://127.0.0.1:5173
pnpm test         # Vitest
pnpm typecheck
pnpm check:secrets  # staged lines: secrets, real emails, my own paths and data
```

`pnpm check:secrets` runs before every commit (and over every tracked file in
CI with `--all`). It flags Google client secrets and tokens, Anthropic keys,
private keys and email addresses outside the example domains. On my Mac it also
flags my own git email, home path, time zone and school domain, and, in staged
lines, the names of my real projects, the titles of my real events and tasks,
and the subjects and sender names of my synced email (sender names already in
the repo, like "GitHub", don't count). It reads those from `~/.project-hub`
when it runs, so the script itself holds none of them.

Stack: a Hono server running as plain TypeScript on Node (no build step for the
server), SQLite through Drizzle, React with Vite and Tailwind. `SPEC.md` is the
full design, built in phases; `CLAUDE.md` holds the working notes for each part.
