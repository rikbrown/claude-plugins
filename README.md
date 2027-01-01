# claude-plugins

My plugins for [Claude Code](https://claude.com/claude-code). Most of them are **mods**: plugins of function hooks that
change Claude Code itself. Mods are an early-access feature, so a Claude Code update can change the API under them.

## Install

```
/plugin marketplace add rikbrown/claude-plugins
/plugin install <name>@rikclaude
```

Pick **user** scope. In sessions that are already open, run `/reload-plugins`.

## Plugins

| Plugin | What it does |
| --- | --- |
| [`jump-to-last-prompt`](plugins/jump-to-last-prompt/README.md) | Scroll the fullscreen transcript to your last prompt with /last or a key chord. |
| [`conn-retry`](plugins/conn-retry/README.md) | Retry with exponential backoff when a response dies on "Connection lost mid-response". |
| [`self-compact`](plugins/self-compact/README.md) | A tool that lets Claude run /compact on its own session, then resume with a prompt it writes, and a reminder to use it when the context is large. |
| [`decisions`](plugins/decisions/README.md) | Claude acts and logs its choices, with a digest page for each epic, and asks you only for a stop. A pane and a band show the open stops, the choices to look at now, the acts that only you can do, the unread replies and the links to the pages of the epic. |
| [`copy-quote`](plugins/copy-quote/README.md) | A [Copy] button under each reply that quotes a draft, which copies the draft without the quote bars. |
| [`agent-row-model`](plugins/agent-row-model/README.md) | Shows each subagent's model and effort in its row of the agent list, with its elapsed time and tokens. |
| [`permission-triage`](plugins/permission-triage/README.md) | Decides each Bash permission prompt, so no unattended session waits on one: allows an rm inside the worktree or a temp directory, denies the rest, and leaves the privacy check's prompts to the person. |
| [`agy`](plugins/agy/README.md) | Gemini agent types that run Google's Antigravity CLI (agy) on your machine, with your own sign-in. |
| [`session-mail`](plugins/session-mail/README.md) | SendMessage and ListAgents reach your Claude Code sessions on other machines, and your Codex CLI and Antigravity CLI sessions, through a small hub you run. |
| [`session-mail-row`](plugins/session-mail-row/README.md) | Shows the mail of session-mail as one dim line for each letter in the transcript, and ctrl+o shows the full text. It comes with `session-mail`. |
| [`session-swap`](plugins/session-swap/README.md) | A command that compacts a long session and starts it again in a new process in the same Orca tab, with a small transcript. A guard refuses a Write of a large file in the directories you name. |

These two need a [TeamClaude](https://github.com/rikbrown/teamclaude) proxy. Their code is in that repository, and this
marketplace installs them from there:

| Plugin | What it does |
| --- | --- |
| [`rikclaude-agents`](https://github.com/rikbrown/teamclaude/blob/rik/main/plugins/rikclaude-agents/README.md) | Effort-pinned subagents for a TeamClaude fleet: one named agent per model and effort level, plus the routing policy that goes with them. |
| [`teamclaude-hud`](https://github.com/rikbrown/teamclaude/blob/rik/main/plugins/teamclaude-hud/README.md) | TeamClaude fleet usage at the right of the prompt footer, and per-seat bars in a /teamclaude pane. |

### From an earlier install

These plugins used to be in `rikbrown/teamclaude`, under the same marketplace name. To get updates from here:

1. In `~/.claude/settings.json`, under `extraKnownMarketplaces.rikclaude`, change `rikbrown/teamclaude` to
   `rikbrown/claude-plugins`.
2. Run `claude plugin marketplace add rikbrown/claude-plugins`.

The plugins stay installed, with their IDs, settings and saved data. Do not remove the old marketplace first: that
uninstalls its plugins.

## Develop

```bash
npm test             # the code that runs under Node.js, on version 22.18 or later
npm run test:mods    # the tests of each mod, with your installed Claude Code
claude --plugin-dir plugins/<name>
```

`session-mail` loads only with `session-mail-row`, so give a `--plugin-dir` for each of the two.

A change reaches installed copies only when `version` in the plugin's `plugin.json` goes up.
