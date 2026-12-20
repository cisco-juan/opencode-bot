> **Snapshot note — opencode-bot.** This is the December 2026 personal-agent landscape research that
> informed the design of `opencode-bot` ("a bot, not a cron job"). It is kept as a dated research
> artifact: product facts reflect the sources listed at the end as of 2026-12-20, and the
> OpenCode-native capabilities it references were checked against OpenCode CLI v2.3.2 the same day.
> See the project README for what the plugin implements today.

# Personal-agent landscape — notes for an "OpenCode bot" plugin

Date: 2026-12-20. Scope: consumer/prosumer personal AI agents ("a bot that lives with you and does things"),
compared with existing OpenCode scheduling plugins and OpenCode-native building blocks.
Evidence: vendor docs, press coverage and GitHub READMEs retrieved by web search/fetch (browser was
disconnected this session; DuckDuckGo HTML returned a captcha). Facts marked **[?]** are uncertain or
unverified from primary sources.

---

## 1. Product snapshots

| | GrowthBot (HubSpot) | Muse (Meta) | OpenBot / open.bot (CopilotKit) | Grok Bot (xAI) | OpenAI Dots | DropBot | OpenClaw |
|---|---|---|---|---|---|---|---|
| **What it is** | HubSpot Labs chatbot for marketing/sales (2016, sunset) | Consumer personal agent ("Hatch"), launched 2026-09-08 | "AI coworkers" workspace; Personal Edition = one Personal Assistant + own computer | "AI teammate with a computer" (built on Cursor infra); 1.0 on 2026-11-11 | Always-on agents inside ChatGPT, announced DevDay 2026-09-29 | Ambiguous name; see note below | MIT self-hosted agent gateway |
| **Target user** | Marketers / sales teams at SMBs | US consumers 18+ (expanded to UK/EU/India/AU etc. later) | Solo power user (free desktop) → teams/enterprise | Prosumer/teams/enterprise | ChatGPT Plus/Pro/Business/Enterprise | (see note) | Developers who self-host |
| **Core capabilities** | Answer data questions from HubSpot/GA/Mailchimp etc.; create posts/contacts; pull reports | Email, calendar, payments (Stripe Link), bookings, shopping, forms, plans; "Secure VM" + built-in browser | Agents with memory, skills, apps, a computer (browser/shell/files), routines, approvals, activity log; bring your own harness (Codex, Claude, Gemini, OpenCode, ACP, Ollama…) | Share a cloud computer (desktop/browser/terminal); routines & triggers; skills from demonstration; bots message each other | Own cloud computer + own browser, notes/memory separate from ChatGPT memory, ChatGPT plugins, own email (`dotmail.com`), background sub-agents | — | 20+ chat channels, shell, browser, cron/heartbeat, memory files, multi-agent routing, skills/plugins, voice |
| **Trigger / run** | User message in Slack, Messenger, SMS, Twitter | Chat (app/WhatsApp); runs in background after you leave; feed of updates; "proactive research" | Chat messages queue; **Routines** (schedule) run without being asked; continuous on its own cloud computer | Chat; **Routines** (schedule) + **event triggers** (Slack thread, GitHub PR); bots trigger bots | Goal you hand over; keeps working between chats; scheduled checks & follow-ups; background sub-agents | — | Channel messages; cron jobs; webhook/event triggers; heartbeat; always-on gateway |
| **Model selection** | Single underlying service | Meta Muse Spark family | Choose provider/harness per Bot; swap provider without losing agent; backup model on plan limit | Model chosen per Bot; hands coding to Grok Build cloud agents | OpenAI frontier models only | — | Any provider (Anthropic/OpenAI/Google/OpenRouter/local); per-agent routing & failover |
| **UI surfaces** | Chat apps only | Muse app (iOS/Android), muse.ai, WhatsApp, later AI glasses; usage meter | Desktop app (Mac/Win/Linux), web (my.open.bot), mobile apps, Slack/Teams | Desktop, iOS/Android, Slack, Teams, video calls, X | ChatGPT desktop/web/mobile, Slack, Teams, email, Apple Watch, CarPlay, phone calls, SMS (beta) | — | WebChat, Control UI, macOS menu bar, iOS/Android nodes, any connected chat app |
| **Permissions / approval** | Account OAuth connections; no approval model [?] | **Sentinel** policy layer; read vs write; per-service granular scopes; asks before sensitive actions; Auto-review lets low-risk repeats through | **Approvals**: sends/shares/posts/deletes always ask; payments always handed to you; Auto mode safety check; per-action always allow/ask/never; **Activity** audit log | Approval cards; "Auto Review"; secure forms for credentials; hand back control for SSO/passkey; vault | **Custom Rules** (allow/approve/block), Auto-review, approval for consequential actions, plug in a personal computer | — | Allowlists, DM pairing, tool policy, sandbox (off by default) |
| **Why it feels like a personal agent** | Personality (loosely Dharmesh's), example-based onboarding, proactive follow-ups | Owns a machine, works while app is closed, learns preferences, suggests unprompted | A named teammate with a job, memory, skills, computer and record of work | Persistent identity, shared computer, knows your logins/preferences, suggests work proactively | Keeps a responsibility over time, several jobs in parallel, "asks before acting on steps you name" | — | Always-on, remembers between chats, messages *you* first |

### Bullets (detail and caveats)

- **GrowthBot** — 2016 HubSpot Labs experiment, the archetype of a "bot for a job" (growth work, not
  generic chat). Reached ~95k users and 15–20k questions/week per its founder (2017). Lessons its author
  published: easy example-based onboarding, reasons to return, proactive notifications, read chat logs as
  a roadmap. Not a personal-agent runtime by today's definition: no autonomy, single service. **[?]** exact
  sunset date not verified.
- **Muse (Meta)** — Safer-by-architecture positioning: per-user Secure VM, Sentinel separate from the
  agent at system level, prompts for approval shown directly to the user (not routed through the model) to
  resist prompt injection. Tiers: free / $20 / $100 per month. Press reported internal concerns about it
  stalling and about sensitive-data exposure — trust is the central risk. Now 10M+ users (Meta, Oct 21).
- **OpenBot (CopilotKit)** — Closest published vocabulary to what we would build: a Bot = Conversations,
  Routines, Memory, Skills, Apps, Computer, Approvals, Activity. Personal Edition is single-user, no
  sign-in, one shared computer; Bot Panel UI and a "Teach a Bot" recording flow. MIT app, but CopilotKit
  Intelligence is separately licensed; PolyForm-style noncommercial terms on older pages **[?]** (licence
  wording differs between pages).
- **Grok Bot (xAI/Cursor)** — "Agent with a computer" but designed around persistent *Bots* rather than
  chats: name, title, avatar, memory, routines, own screen on a shared cloud computer. 1.0 adds team bots,
  proactive offers, Slack/Teams/video-call presence. Routines can be created by showing it once. **[?]**
  relationship to Cursor's code (shared download/API host) is reported but not officially explained.
- **OpenAI Dots** — One dot per person; a personality-like avatar you name and style. Its own cloud computer
  and browser, own email address, parallel background work, and a separate notes store from ChatGPT memory.
  Deliberately scoped: single dot, no public API, memory travels with the dot. Approval-first: "asks before
  it acts on the steps you name".
- **DropBot** — **[?] Ambiguous.** Search surfaces (a) "DropBot: Quick Capture", a *Grok Bot template*
  (Grok Bots Directory, built by Glidewell AI): a drop-box bot that answers quick questions, files reminders,
  forwards tracked items to a "chief of staff" bot, drafts messages for approval and never sends/buys/deletes
  without a yes; (b) the Hermes CEO naming "Muse and Dropbot" as consumer agent apps; (c) unrelated products
  called DropBot (dropbot.me website Q&A widget; Dropbot AI dropshipping tool). Only (a) has a traceable
  product definition and it is a good example of a *narrow role bot*; treat the "personal agent DropBot" as
  unverified until a primary source is found.
- **OpenClaw** — The open-source reference for "always-on personal agent": local Gateway control plane,
  channel-first (you message it where you already chat), model-agnostic with per-agent routing, memory as
  local Markdown files, multi-agent isolation, cron + webhook triggers. Security is honestly documented as
  the weak point (full host access by default; sandboxing off; large CVE surface in third-party skills).

---

## 2. Patterns worth copying for an OpenCode bot plugin

1. **Goal / task intake in conversation, not a form.** All of them start from a sentence ("what's one task
   I can take off your plate?"). Grok Bot and CopilotKit both push *one job per bot* so memory and skills
   stay focused; OpenCode equivalent = one bot profile per project/role, with instructions seeded from a
   short interview.
2. **Persistent task queue with background runs.** Messages that arrive while the bot is busy wait in a
   queue; runs survive closing the window; independent sessions per task mean results read like ordinary
   chats you can continue. OpenBot raises a durable `TaskTable`; we get this for free from sessions +
   automations if every run is a session.
3. **Routines as first-class, created by conversation or by demonstration.** "Do that every Monday at 9"
   creates a schedule. "Watch for X" (event trigger) is the second half. Keep a plain-language list of
   routines viewable and pausable from one panel.
4. **Proactive / "chief of staff" layer.** Grok Bot and Dots both schedule their *own* checks and
   surface "needs your yes" items rather than only replying. A cheap version: a daily digest routine that
   summarizes open loops, plus a heartbeat that only wakes the model when a cheap condition says so
   (OpenCode's `code` automations do this without a model call).
5. **Memory split in two registers.** Global facts about the user vs per-bot learned notes. OpenBot and
   Dots both keep the user's shared facts separate from bot-specific notes; Dots notes are explicitly not a
   full transcript. Markdown files in the project are a natural OpenCode shape.
6. **Approval policy: categories, not per-action fatigue.** Send / pay / delete always ask; everything else
   follows user rules; an auto-review pass can release safe repeats; an activity log shows both what was
   approved and what was refused. Muse's point is worth quoting in any safety page: approving every tiny
   step trains reflexive approval.
7. **Every run is observable.** A per-run record: trigger, what it did, outcome, output, cost. A panel
   list with next-run countdown and last result is the baseline; anything less feels like a cron job.
8. **Model picker per task, with fallback.** Per-bot (or per-routine) model/agent choice plus a fallback
   when the provider is overloaded or the plan is exhausted is standard in OpenBot and OpenClaw.
9. **Notifications are the product for background work.** Push only when attention is needed (approval,
   question, failure, finished while away), with a deep link back into the session. OpenCode already has
   host notifications and push hooks — use them instead of a separate channel.
10. **Narrow role bots compose.** DropBot-template → chief-of-staff pattern, and Grok Bot's bot-to-bot
    messages, show that small single-purpose bots beat one omniscient assistant. Support "bot templates".
11. **Trust story as a feature.** Name the safety layer, say where data lives, show what the bot can reach,
    and prefer handing control back to the human for logins/2FA rather than storing secrets.
12. **Onboarding = one task, then schedule.** The common first-run: install → pick model → name bot →
    give one real task → offer to make it recurring. Avoid a settings wall.

---

## 3. Prior art in OpenCode

| Plugin | What it does | Notes / limits |
|---|---|---|
| **opencode-scheduler** (different-ai) | Natural-language scheduling of `opencode run`; installs launchd / systemd --user / schtasks / cron entries. Tools: `schedule_job`, `list_jobs`, `get_job`, `update_job`, `delete_job`, `run_job`, `job_logs`, `cleanup_global`. Workdir-scoped; no-overlap supervisor; optional timeout; non-interactive (denies questions); built-in "scheduled-job best practices" skill (idempotency, output contract). | Own scheduler outside OpenCode; ~521 stars, ~9k npm downloads/mo; last release Feb 2026; **broken on OpenCode 2.0** (V1 plugin API, issue #28) with V2 ports still open as PRs. No UI, no queue, no memory, no approvals. |
| **opencode-scheduled** (chucky747) | GUI plugin for Desktop 2.3.2: docked *Scheduled* side panel over `experimental.automations`; cron/interval/one-shot with timezone, per-task chat sessions, model selection, manual runs, filters/search, "this session" scope. | Wraps native automations rather than owning timers; requires `experimental.automations: true`; assumes a Scheduled project directory exists; Desktop only. |
| **opencode-schedule-center** (meiyx7) | GUI dashboard over the official Automation API (0.2.x targets 2.4.2): list/create/pause/resume/delete, prompt/code/shell display, provider→model→variant picker, bind to existing session, detail/copy, Settings page + modal. | Explicitly refuses to own scheduling, compute trigger times or store history — good boundary. New tasks are prompt-only; no shell/code creation; no task content beyond the official model. |
| **opencode-schedule** (davidprokopec) | `/schedule 1hour implement this` — defers a prompt into the same session after a delay. TUI + server halves; timers owned by server (survive closing TUI); Desktop Schedules panel; list/cancel. | One-shot delays only (max 30 days), no cron, no recurring, no separate session, no approvals/queue. ~220 downloads/mo. |
| **opencode-plugin-opencoder** (opencodeco) | Not a scheduler: three agent prompts (orchestrator / planner / builder) that run an endless Plan-Build-Commit loop with automatic git commits and pushes. | Pure promptware; no triggers, no UI, no memory, no safety model; "infinite loop" is self-directed. |
| **oh-my-opencode / oh-my-openagent** (code-yeongyu) | Large orchestration harness: 11+ agents (Sisyphus, Hephaestus, Prometheus, Oracle, Librarian, Explore…), 50+ lifecycle hooks, keyword modes (`ulw`, `team-mode`), background agents with result retrieval, todo-continuation when a session goes idle, model routing by category, tmux panes. | Very strong execution/continuation layer, but it is a *coding harness*: no notion of a personal user, routines/triggers, approvals for side effects, or an activity feed. Sustainable Use License. |
| Others seen (same space) | `opencode-scheduled-jobs` (cchoe1), `opencode-scheduled-tasks` (LAUFLO), `opencode-tasks` (jdormit), `opencode-cron` (youyouhe), `opencode-routines` (EmilioEsposito), `opencode-push` / `oc-notify` / `opencode-alert` (notifications). | The scheduling niche is crowded at the *timer + panel* level and converges on "each run = a new session". |

---

## 4. Gaps and positioning for our plugin

**What none of them do**

- **No personal-agent layer.** None has a persistent *bot identity* with instructions, its own memory
  notes, and a rolling relationship with the user — they schedule prompts for a developer.
- **No goal/queue model.** Nothing accepts "here are my open responsibilities", breaks them into tasks,
  keeps a queue with states (queued / running / waiting-for-me / done / failed) and lets you continue a
  run's session. Jobs are fire-and-forget prompts.
- **No approval model.** `opencode-scheduler` forces non-interactive runs (deny questions); the GUI
  plugins show nothing about what a scheduled run is allowed to do. There is no "sends/pays/deletes ask
  first; everything else per rule" policy and no activity log.
- **No notification/deep-link story.** Background results sit in logs or in a session you must go find;
  push plugins exist separately and only fire on turn end.
- **No memory or skills.** Nothing carries preferences between runs (apart from oh-my-opencode's coding
  context), and nothing turns a good run into a reusable routine/skill.
- **No unified review surface.** Schedule Center is a dashboard, chucky747's is a session panel; neither
  combines queue, calendar of upcoming runs, open loops and approvals.
- **Compatibility churn.** Most scheduling plugins were written against V1 or early V2 APIs; native
  Automations (2.4.x) now cover timers, intervals, cron, MCP events and prompt/code/shell actions, so a new
  plugin should wrap the native engine instead of owning timers.

**Positioning statement (draft).** *"A bot, not a cron job."* The plugin gives an OpenCode user one (or a
few) named personal agents built on native Automations and background sessions: talk to it about goals;
it keeps a task queue, runs routines and event- and condition-based checks without a model call until
something matters, asks before consequential actions, keeps notes, picks a model per bot/routine, and
reports back through host notifications and a single Bot panel (now / upcoming / needs you / done). The
native engine does scheduling; we add identity, queue, memory, approvals and the panel.

**Smallest useful cut (suggested).** Bot profile (name/instructions/model) → task intake into a queue →
routine creation prompt when a task repeats → wrapper over automation create/list/pause/run with
"new session per run" → Bot panel with counts and last outcome → approval card for risky actions → push
on "needs attention". Everything else (skills, templates, multi-bot) later.

---

## 5. OpenCode-native capabilities to build on

- **Automations (2.4+).** Triggers `at`, `every` (min 1 minute), `cron` (5-field + `tz`), and `event`
  (MCP push events, beta; created from a local session tool, not over HTTP). Actions `prompt` (to a
  session or a child subagent with its own model), `code` (Code Mode JS, no model call, 30 s / 32 KB cap,
  one `send` per run, persistent JSON `state`), `shell` (fixed command, approved once at creation and not
  rechecked). Fields include `expires`, `timeout`, `status` (active/paused/done), `nextDueAt`, `runCount`,
  `lastOutcome`, `lastOutput`. API `/api/experimental/automation`, tools `automation_*`, `/automation`
  command, and from 2.4.1 plugin `ctx.experimental.automation`. Disable with `"automations": false`.
- **Background sessions & subagents.** Each routine run can be a fresh session in a project (or a child
  subagent that does not report back into the current chat); session backgrounding for long tools.
- **Push notifications.** Server push API (`ctx.experimental.push.send` / `hook("send")`) with ids,
  attention flag, skip/replace; plus GUI `ctx.attention.notify` (system notification + sound, deep-links to
  the session, respects user notification settings).
- **GUI plugins.** `./gui-experimental` export: side panels, session screen APIs, tabs, toasts, dialogs,
  embeds, `ui.chart`/widgets; now also in Web and remote servers (2.6.6). Enables a real Bot panel rather
  than slash commands.

---

## Sources

- GrowthBot: community.hubspot.com/t/meet-growthbot-from-hubspot-labs/33435; thinkgrowth.org "How to build a charming chatbot"; cmswire.com (2016-11-10)
- Muse: reuters.com 2026-09-08; axios.com 2026-09-08; wired.com 2026-09-08; techcrunch.com 2026-09-08; cnbc.com 2026-09-08
- OpenBot: github.com/CopilotKit/OpenBot (docs/how-openbot-works.md, docs/personal-edition.md); openbot.run; open.bot/what-is-openbot; copilotkit.ai/blog/introducing-openbot-1-0
- Grok Bot: x.ai/bot/guides/grok-bot-101; docs.x.ai/grok-bot/*; x.ai/news/designing-grok-bot; grok.com/news/grok-bot-1-0; apps.apple.com/us/app/grok-bot/id6794501026
- OpenAI Dots: chatgpt.com/dots; help.openai.com/en/articles/20001530; developers.openai.com/training/walkthroughs/personalize-your-dot; openai.com/business/dots; wired.com 2026-09-29; theverge.com 2026-12-15; engadget.com 2026-12-18
- DropBot: grokbotsdirectory.com/bots/dropbot-quick-capture-by-cat-5EXl13; finance.biggo.com (Hermes CEO); dropbot.me; dropbotai.com
- OpenClaw: docs.openclaw.ai/help/faq/what-is-openclaw; docs.openclaw.ai/start/why-openclaw; everpod.ai/guides/what-is-openclaw; brandefense.io/odin-research/what-is-openclaw
- OpenCode plugins: github.com/different-ai/opencode-scheduler (README, issue #28); github.com/chucky747/opencode-scheduled; github.com/meiyx7/opencode-schedule-center; github.com/davidprokopec/opencode-schedule; github.com/opencodeco/opencode-plugin-opencoder; github.com/code-yeongyu/oh-my-opencode (docs/features.md); omo.dev/docs
- OpenCode native: opencode.ai/docs/build/api; github.com/anomalyco/opencode PR #64160 and packages/schema/src/automation.ts; opencode.ai/docs/build/plugins/gui; opencode.ai/docs/build/plugins/server (push); opencode.ai/changelog; redreamality.com/blog/opencode-2-4-automations-mcp-events; tlmforge.dev/blog/opencode-automations-shell-permission-recheck
- Comparison context: intelligenceprogress.com/personal-agents
