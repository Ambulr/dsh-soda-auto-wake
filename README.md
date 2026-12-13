# auto-wake

> **Archived — no longer maintained.** This plugin has been merged into [dsh-soda-session-keeper](https://github.com/Ambulr/dsh-soda-session-keeper). Install that instead; this repository is kept for reference only.

**English** | [中文](README.zh.md)

Per-session auto-wake for DeepSeek Harness. When an enabled session has been idle long enough, the plugin wakes it once with `agent.followup()` and lets the model decide whether to speak up or keep working.

DSH only runs when you type something. This plugin adds the other half: a session can start a turn on its own — but only the sessions you explicitly turn on.

## Features

- **Per-session toggle.** Each session decides for itself. New sessions are off by default; turn one on from the button in the composer toolbar.
- **Visual state.** Off is a hollow dot with grey text; on is a filled brand-coloured pill with a solid dot. Enabled sessions also get a small dot at the end of their row in the sidebar session list.
- **Two behaviour modes.** `talk` outputs text only; `act` may read files, run commands and modify content.
- **Manual trigger.** "Trigger once now" in the settings page ignores the interval and daily cap, for verifying your configuration.

## Install

```bash
dsh plugin install <path-or-package>
```

Or install the bundle into the active profile:

```
plugin_manager install_bundle <package-dir>
```

## Usage

1. Open a session.
2. Click **Auto Wake** in the composer toolbar (next to the permission control).
3. Leave the session alone for the configured idle threshold; it wakes once and the model responds.

The plugin page (**Settings → Auto Wake**, or the config card on the plugin detail page) holds the global tuning: interval, idle threshold, daily cap, check interval, behaviour mode, and a per-session list.

## Configuration

| Key | Default | Description |
|---|---|---|
| `sessions` | `{}` | Per-session switches, `sessionId -> true`. Absent means off |
| `mode` | `act` | `talk` = text only; `act` = may read, run, modify |
| `intervalMin` | 30 | Minimum minutes between two wakes |
| `idleMin` | 10 | Minutes a session must be idle before it may be woken |
| `maxPerDay` | 8 | Daily wake cap across all sessions, resets at local midnight |
| `tickSec` | 20 | How often conditions are checked; affects precision only |

Stored in `~/.dsh/dsh-auto-wake.json` (uses `DSH_HOME` when set). Values in `cordis.patch.yml` act as the baseline.

## How it works

| Piece | Mechanism |
|---|---|
| Wake | `ctx.agents.list()` → filter `status === 'idle'` and session enabled → `agent.followup(message)` |
| Idle tracking | Polling: the "last active" timestamp is refreshed while the agent is not idle, frozen once it becomes idle; the difference is the idle duration |
| Toolbar button | Registered in `conversation.input.left`, reads the current `sessionId` from slot props |
| Session-list dot | Registered in `sidebar.session.row.trailing`, keyed by `sessionId` |
| Settings panel | Registered in `settings.section` and `plugins.bundle.config` |
| Data | Same-origin routes `/dsh-auto-wake/state` and `/dsh-auto-wake/config` on the DSH web server; the client shares one polling loop |

The wake message is written to session history and stays visible:

```
【Auto Wake · 21:40】This session has been idle for 14 minutes; this is wake-up #3 today, not a message from the user.
Currently allowed: read files, run commands, modify content, or just output text.
Say something if you have something to say; if there is nothing to handle, one short line is enough.
```

## Limitations

- Main sessions only; subagents are skipped.
- Never creates a session. With no enabled session open, nothing happens.
- Every wake is a full model request carrying the session history — keep the interval sane.
- Today's counter and idle baselines live in memory; they reset when DSH restarts.
- The wake message appears as a user-role message tagged `proactive`; there is no dedicated card style.

## Development

```bash
node test.mjs
```

Drives the real `Proactive` class with a fake ctx and fake agents, shifting `Date.now` to simulate time. 28 assertions covering per-session switching, idle threshold, interval, daily cap, subagent skipping, manual trigger and route registration.

## License

MIT

## Other projects

- [dsh-soda-download-radar](https://github.com/Ambulr/dsh-soda-download-radar) — download progress radar for DSH
- [dsh-soda-todo-nag](https://github.com/Ambulr/dsh-soda-todo-nag) — todo discipline guard
- [dsh-soda-restore](https://github.com/Ambulr/dsh-soda-restore) — memory self-check, session archiving, version reconciliation
- [dsh-soda-authoring](https://github.com/Ambulr/dsh-soda-authoring) — plugin and skill authoring handbook
