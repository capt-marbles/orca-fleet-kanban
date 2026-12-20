# Orca Fleet Kanban

![Orca Fleet Kanban](assets/cover.png)

A live multi-bot execution Kanban board and right-sidebar triage plugin for [Orca](https://github.com/stablyai/orca). Monitor every bot on your machine in one place — answer blocking **Needs you** questions with one-click replies, track live workers and subtask progress bars, watch **Waiting** wake timers, and launch **Planned** items with a single click on `▷ Run`.

## Features

- **Dedicated `Needs you` column first** — High-contrast amber decision cards surface questions blocking your bots right at the top-left, with recommended options highlighted, clean wrapping for long multi-clause choices, and inline custom reply inputs.
- **Full-width `.orcaboard` custom editor (`List | Board` toggle)** — JetBrains Mono dark-grid command center styled with Orca `--orca-*` theme tokens and live light/dark switching. Switch between a 5-column Kanban board and a grouped List view with a pinned `Needs you` action rail.
- **Live worker badges & persistent subtask checklists** — See active agent dispatches (`claude`, `codex`, `antigravity`, workspace, state) alongside per-card progress bars (`2/4`) and interactive checklists stored in plugin storage.
- **One-click `▷ Run` & drag-and-drop transitions** — Start any `Planned` task with `▷ Run` or drag cards across columns. Moving an item with open linked work (live workers, open/draft PRs, or active automations) to `Done` prompts for explicit confirmation before force-closing.
- **Right-sidebar triage panel & live status bar** — Built with Orca native TSX components for fast triage without leaving your code, paired with a live status bar indicator (`2 Needs you · 2 active`) that opens your board in one click.

| List View | Right-Sidebar Triage |
| --- | --- |
| ![List view with pinned Needs you action rail](assets/screenshot-list.png) | ![Right-sidebar Fleet Kanban triage panel](assets/screenshot-sidebar.png) |

## Installation

Install directly from GitHub with the Orca CLI:

```sh
orca plugin install capt-marbles/orca-fleet-kanban
```

Orca prints the plugin's exact permission summary and consent fingerprint before installing; approve it with the `--approve <fingerprint>` flag Orca outputs (or install from Orca's Plugins UI).

## Quick Start

- **Status bar**: Click the **Fleet Kanban** indicator in Orca's bottom status bar (`N Needs you · M active`) to open `~/.orca/fleet-kanban.orcaboard`.
- **Right sidebar**: Open the **Fleet Kanban** panel in Orca's right sidebar to reply to `Needs you` items inline, filter by bot, browse `Active / Waiting / Planned` tabs, queue new planned tasks, or press **Open Full Board**.
- **Command palette**: Run **Open Fleet Kanban Board** (`orca-fleet-kanban.openBoard`).
- **New board file**: Create a new `.orcaboard` file from Orca's `+` tab menu (`Fleet Kanban Board`) to save per-workspace board filters (`view`, `selectedBot`, `showDone`, `search`).

## Paired / Remote Host Setup

To monitor bots running on a paired remote Orca host from another laptop:

1. Pair with the remote host (`orca environment add`) and confirm its saved name with `orca environment list`.
2. Install the plugin locally:

   ```sh
   orca plugin install capt-marbles/orca-fleet-kanban
   ```

3. Open **Settings → Plugins → Orca Fleet Kanban** and set **Orca Environment** (`orcaEnvironment`) to your saved environment name (leave blank to monitor your local Orca host).

When `orcaEnvironment` is set, every bot/item query and chat lookup targets that paired host (`--environment <name>`) and an `Env: <name>` badge appears in both the full board header and right-sidebar panel, while opening `.orcaboard` stays strictly local in your desktop window.

## Permissions & Trust

Orca Fleet Kanban runs with the **`trusted-worker`** execution profile so its Node worker can aggregate live bot state across your local or paired Orca runtime and keep the status bar and open boards synced.

| Capability / Mechanism | Why it is needed | Scope & Behavior |
| --- | --- | --- |
| `execution: "trusted-worker"` | Runs `src/worker.ts` in Orca's out-of-process Node plugin worker to query `orca` CLI state, maintain an in-memory snapshot cache, and push `fleet.boardUpdated` events to open panels/editors. | Executes `orca` strictly via `child_process.execFile` (never shell interpolation) with `ORCA_SESSION_ID`, `ORCA_BOT_ID`, `ORCA_CHAT_ID`, and `ORCA_TERMINAL_HANDLE` stripped from child env. |
| `storage:own` | Persists per-card subtask checklists (`subtasks.v1`) and optimistic pending write state so UI actions reconcile cleanly across reloads. | Scoped exclusively to this plugin's own Orca storage bucket. |
| `settings:own` | Reads the optional `orcaEnvironment` plugin setting (and listens for live changes) to monitor a paired remote Orca host instead of the local host. | Scoped exclusively to this plugin's own Orca settings. |
| `workspace:read` | Lists open Orca workspaces (`workspace.list`) to locate the deepest local workspace containing `~/.orca/fleet-kanban.orcaboard`. | Read-only workspace metadata lookup. |
| `workspace:write` | Switches Orca's main pane to the workspace (`workspace.open`) and opens `~/.orca/fleet-kanban.orcaboard` (`editor.open`) when triggered from the sidebar, command palette, or status bar. | Only switches to and opens the plugin's `.orcaboard` file on explicit user action. |

### Read / Write CLI Behavior

- **Reads**: Queries `orca bot list --json`, `orca bot item list --bot <name> --all --json`, `orca bot work list --bot <name> --json`, and `orca bot item show <n> --json` (for `Needs you` decision details) in parallel — passing `--environment <name>` whenever `orcaEnvironment` is configured — and keeps an instant warmed cache (`forceRefresh: false`) paired with background refreshes that preserve scroll positions.
- **Writes**: Orca restricts direct `orca bot item add|set|done|cancel` mutations to a bot's own chat session. By default, standalone write actions attempt the direct CLI first and fall back cleanly to an inline notice with a one-click **Open Chat** shortcut.

### Optional On-Demand Automation Dispatcher

To enable true 1-click **Needs you** replies, custom replies, **Run** (Planned), and **Wake** (Waiting) without jumping out of the board to Bot Chat, configure an optional action-queue hook at `~/.orca/fleet-kanban-actions/config.json` (read dynamically on every action and refresh — no plugin restart required):

```json
{
  "responderAutomationId": "00000000-0000-4000-8000-000000000000",
  "remoteHost": ""
}
```

- When `responderAutomationId` is set, clicking an option, Send, Run, or Wake deduplicates recent clicks (60s window), appends a JSONL request to `~/.orca/fleet-kanban-actions/requests.jsonl`, triggers `orca automations run <responderAutomationId> --json` (forwarding `--environment <orcaEnvironment>` when set, with 1.5s leading+trailing coalescing), and renders live `Queued` / `Claiming` / `Dispatched` / `Failed` badges read from `applied.json` directly on each card.
- When monitoring a paired remote host from a laptop, set `remoteHost` (e.g. `user@remote-host`) to write `requests.jsonl` and read `requests.jsonl` + `applied.json` over non-interactive SSH (`ssh -o BatchMode=yes -o ConnectTimeout=8 -- <remoteHost> python3 -`).
- Leave `responderAutomationId` blank (or omit `config.json`) to keep the default direct-CLI / **Open Chat** fallback behavior.

## Development & Testing

```sh
# Regenerate Orca host/panel/worker TypeScript definitions into .orca/types/
orca plugin types .

# Validate manifest, images, and contribution schema
orca plugin validate .

# Render all panel check scenarios (empty, activeFleet, needsYou, longNeedsYouOptions, errorState)
orca plugin check .

# Run unit, worker, document-sync, and component tests
orca plugin test .

# Inspect resolved plugin metadata and capabilities
orca plugin inspect .

# Live reload inside Orca while developing
orca plugin dev watch .
```

## License

[MIT](LICENSE) © 2026 Andrew Walker
