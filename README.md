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

## Permissions & Trust

Orca Fleet Kanban runs with the **`trusted-worker`** execution profile so its Node worker can aggregate live bot state across your local Orca runtime and keep the status bar and open boards synced.

| Capability / Mechanism | Why it is needed | Scope & Behavior |
| --- | --- | --- |
| `execution: "trusted-worker"` | Runs `src/worker.ts` in Orca's out-of-process Node plugin worker to query `orca` CLI state, maintain an in-memory snapshot cache, and push `fleet.boardUpdated` events to open panels/editors. | Executes `orca` strictly via `child_process.execFile` (never shell interpolation) with `ORCA_SESSION_ID`, `ORCA_BOT_ID`, and `ORCA_CHAT_ID` stripped from child env. |
| `storage:own` | Persists per-card subtask checklists (`subtasks.v1`) and optimistic pending write state so UI actions reconcile cleanly across reloads. | Scoped exclusively to this plugin's own Orca storage bucket. |
| `workspace:read` | Lists open Orca workspaces (`workspace.list`) to check whether `~/.orca` is already open before opening `fleet-kanban.orcaboard`. | Read-only workspace metadata lookup. |
| `workspace:write` | Opens `~/.orca/fleet-kanban.orcaboard` directly inside Orca's main editor pane (`editor.open`) when triggered from the sidebar, command palette, or status bar. | Only opens the plugin's `.orcaboard` file on explicit user action. |

### Read / Write CLI Behavior

- **Reads**: Queries `orca bot list --json`, `orca bot item list --bot <name> --all --json`, `orca bot work list --bot <name> --json`, and `orca bot item show --bot <name> <n> --json` (for `Needs you` decision details) in parallel, keeping an instant warmed cache (`forceRefresh: false`) paired with background refreshes.
- **Writes**: Orca restricts direct `orca bot item add|set|done|cancel` mutations to a bot's own chat session. From a standalone plugin worker, write actions (`Run`, `Needs you` quick reply, status drag, `+ New Task`) attempt the direct CLI first and automatically fall back to Orca's documented `orca orchestration send --to bot:<name> [--item <n>] --type handoff` flow, recording optimistic pending state in `storage:own` that clears automatically once the bot applies the update.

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
