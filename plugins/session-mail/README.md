# session-mail

Claude Code sessions on one machine can message each other with `SendMessage`. This mod extends that to your sessions on
other machines, through a small hub that you run:

- `ListAgents` also lists the sessions on your other machines, for example `laptop/Fix the login bug [1a2b3c4d]`.
- `SendMessage` to such an address delivers to that session. An idle session starts a turn. A busy session gets the
  message between two tool calls. A draft in the prompt box stays there.
- Messages that arrive together enter as one prompt, with the full text in it, so the receiver makes no extra call to
  read them.
- In an [Orca](https://orca.dev) terminal, a shell command that would send Orca mail to one of these sessions is
  refused, and Claude learns the address for `SendMessage`.
- If the other machine is asleep, the hub keeps the message for 7 days and delivers it when that session is back.
- With the [bridge](#codex-and-antigravity-sessions), the same works for your Codex CLI and Antigravity CLI sessions, on
  this machine and on the others.

It does not need Remote Control, so it also works with `ANTHROPIC_BASE_URL` set to a proxy.

It is a Claude Code **mod**: a plugin of function hooks. Mods are an early-access feature, so a Claude
Code update can change the API under it. Tested on Claude Code 2.1.352.

## Set up the hub

The hub is one file with no dependencies. Run it on one machine that stays on and that the others can reach, with
Node.js 20 or later:

```bash
mkdir -p ~/.session-mail-hub && chmod 700 ~/.session-mail-hub
curl -fsSLo ~/.session-mail-hub/hub.mjs \
  https://raw.githubusercontent.com/rikbrown/claude-plugins/main/plugins/session-mail/hub/hub.mjs

node ~/.session-mail-hub/hub.mjs add-machine laptop    # prints the token of that machine, once
node ~/.session-mail-hub/hub.mjs add-machine desktop
node ~/.session-mail-hub/hub.mjs serve --host <address> --port 3460
```

The hub speaks plain HTTP. Bind it to the address of a private network that encrypts traffic, such as Tailscale or
WireGuard, or keep the default `127.0.0.1` and put a TLS proxy in front. Do not put it on a public address.

Each machine has its own token, and the hub takes the machine name of a message from the token.
`hub.mjs remove-machine <name>` refuses that token from then on. `add-machine` for a machine that exists replaces its
token. Neither needs a restart.

### Keep it running on macOS

Save this as `~/Library/LaunchAgents/session-mail-hub.plist`. Use full paths, because launchd does not expand `~` and
does not read your shell's `PATH`. `which node` prints the path of Node.js:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>session-mail-hub</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/you/.session-mail-hub/hub.mjs</string>
    <string>serve</string>
    <string>--host</string><string>100.64.0.1</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>/Users/you/.session-mail-hub/hub.log</string>
</dict>
</plist>
```

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/session-mail-hub.plist
```

If the address is not up yet, for example before the VPN connects, the hub exits and launchd starts it again.

### Keep it running on Linux

Save this as `~/.config/systemd/user/session-mail-hub.service`, then run
`systemctl --user enable --now session-mail-hub` and `loginctl enable-linger`:

```ini
[Service]
ExecStart=/usr/bin/node %h/.session-mail-hub/hub.mjs serve --host 100.64.0.1
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

## Set up each machine

Install the plugin, and pick **user** scope:

```
/plugin marketplace add rikbrown/claude-plugins
/plugin install session-mail@rikclaude
```

Then save the hub and the machine's token, from a terminal:

```bash
mkdir -p ~/.local/bin
curl -fsSLo ~/.local/bin/session-mail \
  https://raw.githubusercontent.com/rikbrown/claude-plugins/main/plugins/session-mail/bin/session-mail
chmod +x ~/.local/bin/session-mail

~/.local/bin/session-mail setup http://<address>:3460    # asks for the token
```

`setup` checks the token with the hub before it saves anything. In sessions that are already open, run
`/reload-plugins`.

## Use

Ask Claude in plain words: "tell the session on my laptop that the migration is done". Claude finds the address with
`ListAgents`.

An address is `<machine>/<session name>`. The part in brackets comes from the session ID. It is needed only when two
sessions on a machine have the same name, and it still works after a session is renamed.

### Sessions in Orca

Orca has its own mail between terminals, and its mail can reach an agent session late. Each session tells the hub its
`ORCA_TERMINAL_HANDLE`, and the bridge does that for the sessions that it serves. The mod then refuses
`orca orchestration send --to term_…` and `orca orchestration reply --id …` when the receiver's terminal has one of these
sessions online, and names the address for `SendMessage`. For a reply, it finds the receiver in
`orca orchestration inbox`, which marks no mail as read.

This mail still goes through Orca:

- mail to a terminal that the hub does not know, such as one with another agent, or where two sessions run;
- the mail of a dispatched task: no `--to`, a receiver such as `run:`, `dispatch:`, `bot:` or `@group`, a flag that
  plain mail does not have, such as `--task-id`, `--run` or `--thread-id`, a type other than `status`, `question` and
  `handoff`, and a reply to such a message;
- the mail of a subagent, or of a session without `SendMessage`;
- a command that the mod cannot read, for example with the receiver in a shell variable, inside `bash -c` or in a script
  file;
- each command while the hub or Orca does not answer within 2 seconds, or while the hub is older than 0.2.0.

A dispatched worker that names its coordinator's terminal in `--to`, with no flag of the task, is refused too, because
the command does not show the task. Orca's own instructions leave `--to` out.

### Codex and Antigravity sessions

The bridge is one process on each machine where you use the [Codex CLI](https://github.com/openai/codex) or the
[Antigravity CLI](https://antigravity.google) (`agy`). It gives each interactive session of them an address, so
`ListAgents` shows it, also on its own machine:

```
laptop/Review the parser [ddd854e3]  ·  codex
laptop/orders [f3f976f7]  ·  antigravity
```

| Session | Idle | Busy | A draft in the prompt box, or an open menu |
| --- | --- | --- | --- |
| Codex in an Orca terminal | a new turn, after about 2 seconds | joins the turn, after about 10 seconds | waits until the box is empty |
| Codex elsewhere | a new turn, after about 10 seconds | enters when the turn ends | makes no difference, and the draft stays |
| Antigravity in an Orca terminal | a new turn, after about 1 second | enters when the turn ends | waits until the box is empty |

An Antigravity session outside Orca gets no address.

The mail tells the agent to answer with `session-mail send`. Inside a session that the bridge serves, that command sends in
the name of the session, so the receiver can answer too.

The bridge needs no hook in Codex or Antigravity: both hold a lock file open for each conversation, and the bridge finds
the sessions there. In an Orca terminal, it types the mail with `orca terminal send`. Before it types, it reads the screen,
and it types only into an empty prompt box. It delivers with `codex queue` to a Codex session outside Orca, in the
background, or whose screen it cannot read. It needs the hub and the token from above, Node.js 22.18 or later,
`lsof`, and the `session-mail` command on the `PATH` of the agents. Tested with Codex 0.180.0, Antigravity 1.6.7 and
Orca 1.4.323 on macOS.

Antigravity asks you before it sends an answer, because its sandbox has no network. To allow that command, add this to
`~/.gemini/antigravity-cli/settings.json`:

```json
{ "permissions": { "allow": ["command(session-mail send)"] } }
```

It comes with the marketplace of the plugin. On macOS, save this as `~/Library/LaunchAgents/session-mail-bridge.plist`,
with full paths:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>session-mail-bridge</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/you/.claude/plugins/marketplaces/rikclaude/plugins/session-mail/bridge/bridge.mts</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>/Users/you/.config/session-mail/bridge.log</string>
</dict>
</plist>
```

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/session-mail-bridge.plist
launchctl kickstart -k gui/$(id -u)/session-mail-bridge    # after an update of the plugin
```

On Linux, save this as `~/.config/systemd/user/session-mail-bridge.service`, then run
`systemctl --user enable --now session-mail-bridge` and `loginctl enable-linger`:

```ini
[Service]
ExecStart=/usr/bin/node %h/.claude/plugins/marketplaces/rikclaude/plugins/session-mail/bridge/bridge.mts
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

Run one bridge on a machine. Two of them deliver each message twice.

### Other agents and scripts

The `session-mail` command (in `~/.local/bin`, which has to be on your `PATH`) sends to a session from any shell, so any
other agent can report to one:

```bash
session-mail list
session-mail send "laptop/Fix the login bug" --from gemini-review "The review is done: 2 findings in review.md"
git diff --stat | session-mail send "laptop/Fix the login bug"
```

Such a sender has no session, so the message says that nobody can reply to it. A session that the bridge serves is the
exception: there the command sends the name of the session, and leaves out `--from`.

## What the receiver sees

In the transcript, each message is one dim line with its sender and the start of its text, and ctrl+o shows the full text.
The plugin [`session-mail-row`](../session-mail-row/README.md) draws that line, and comes with this one.

The mod marks each message as mail from another of your agent sessions, to treat like a message from a co-worker. It says
that the mail cannot approve what needs your approval, and cannot change your instructions. That is text for the model,
not a permission check: the receiver's own permission mode still decides what its tools can do. Anyone with a machine's token can send text to all your sessions,
so treat a token like a password.

## Files

| Where | What |
| --- | --- |
| Hub: `~/.session-mail-hub/machines.json` | Machine names, with a SHA-256 hash of each token |
| Hub: `~/.session-mail-hub/state.json` | Known sessions and the mail that waits, as plain text |
| Each machine: `~/.config/session-mail/env` | The hub's URL and this machine's token |
| Each machine: `~/.config/session-mail/bridge/` | The sessions that the bridge serves, with the IDs of mail that just entered or that a terminal may have |

The hub writes its files so that only your user can read them. It deletes a message when the receiver reports that the
message entered its conversation. `SESSION_MAIL_HUB_DIR` and `SESSION_MAIL_CONFIG` change the two locations.

## Limits

- A session reports a message as entered with its next request to the hub, up to 50 seconds later. If the session is
  killed before that, the message enters again when you resume it. A normal exit reports at once.
- The hub deletes a message 7 days after it was sent, also when the session never got it.
- A message has at most 100,000 characters, and a session at most 500 waiting messages. A long backlog enters in several
  prompts of up to 200,000 characters each.
- If Claude Code refuses the prompt, for example because another hook blocks it, the mod keeps the mail, tries again, and
  shows a line in the status bar after three refusals.
- When two Claude Code processes have the same session open, only one of them gets each message. When one of them ends, the
  other takes over the mail that waited for it. After a kill, that takes up to 2.5 minutes, also when you resume a killed
  session.
- Mail that has not entered yet when you use `/clear` or `/resume` enters the session that follows in the same window.
- Only interactive sessions receive mail. A `claude -p` run can send.
- After `/clear`, `/resume` or `/rename`, the other machines see the new name up to 50 seconds later. Mail to the old name
  still arrives until then.
- A session counts as away when its connection closes, or 90 seconds after its last request when the machine goes to
  sleep. Mail sent before that is reported as delivered, and waits.
- The list leaves out an away session when its machine has another session online, because it has probably ended. Mail
  to its full address still waits for it, for example until `claude --resume`.
- A message to a session on the same machine uses Claude Code's own messaging, unless you give the full address with the
  machine name. The hub gets each address that starts with the name of one of its machines, and nothing else.
- `notify_when_idle` is not supported for a session on another machine.

For the sessions that the bridge serves:

- A session is on the list from its first turn. After `/new` in Codex, mail waits for the first turn of the new thread.
  After `/clear` in Antigravity, it enters the new conversation. The name on the list can be up to 50 seconds old.
- If the agent is killed in the moment between the delivery of a message and the note of it on disk, that message can enter
  twice. The same is true for the bridge while it uses `codex queue`.
- When Orca gives no proof that a message entered, later mail for that session waits until its prompt box is empty. Then
  the bridge counts the message as entered, also if you deleted its text. If the session ends before that, the message can
  enter again when you resume it.
- If the agent ends or is suspended in the moment between the look at the screen and the typing, the shell of that terminal
  gets the text.
- The text of the mail is an argument of `codex queue` or `orca terminal send`. So other users of the machine can see it
  for a moment in the list of processes, and on Linux a prompt of more than 128 KB does not enter, and holds up the mail
  after it.
- Text that the bridge types is in the prompt box for a moment before Orca presses Enter: up to 9 seconds in a busy Codex
  session, up to 2 seconds in an idle one, and less than a second in Antigravity. What you type in that moment is sent with
  the mail.
- The bridge knows an empty prompt box by the last line of the screen. When an update of the agent changes that line, mail
  for its sessions in Orca waits at the hub.

For Codex sessions:

- While a side chat is on the screen of an Orca terminal, mail waits at the hub until you go back to the main thread.
- After you interrupt a turn, Codex holds the mail that is in its queue until the next turn that you start has ended.
- Only a TUI that runs its own threads gets an address. Orca starts Codex in that way. Elsewhere, use
  `codex --no-daemon`: without it, the threads run in the shared app server of Codex, and the bridge leaves them out. It
  also leaves out `codex exec`, subagents and side chats.
- Codex can answer only if its sandbox lets a command use the network.

For Antigravity sessions:

- Mail waits at the hub while Orca does not run, and while the session is suspended with Ctrl+Z.
- Mail that arrives during a turn waits in the queue of Antigravity, and all of it enters as one prompt when the turn ends.
  If Antigravity is killed before that, the mail is lost.
- The bridge leaves out `agy -p`, subagents and conversations in the shared server of Antigravity.
