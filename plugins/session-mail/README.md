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

An address is `<machine>/<session name>`. The part in brackets is the start of the session ID. It is needed only when two
sessions on a machine have the same name, and it still works after a session is renamed.

### Sessions in Orca

Orca has its own mail between terminals, and its mail can reach a Claude Code session late. Each session tells the hub
its `ORCA_TERMINAL_HANDLE`. The mod then refuses `orca orchestration send --to term_…` and
`orca orchestration reply --id …` when the receiver's terminal has a Claude Code session online, and names the address
for `SendMessage`. For a reply, it finds the receiver in `orca orchestration inbox`, which marks no mail as read.

This mail still goes through Orca:

- mail to a terminal that the hub does not know, such as one with another agent, or where two sessions run;
- the mail of a dispatched task: no `--to`, a receiver such as `run:`, `dispatch:`, `bot:` or `@group`, a flag that
  plain mail does not have, such as `--task-id`, `--run` or `--thread-id`, a type other than `status`, `question` and
  `handoff`, and a reply to such a message;
- the mail of a subagent, or of a session without `SendMessage`;
- a command that the mod cannot read, for example with the receiver in a shell variable, inside `bash -c` or in a script
  file;
- each command while the hub or Orca does not answer within 2 seconds, or while the hub is older than 0.2.0.

A dispatched worker that names its coordinator's terminal in `--to`, with no flag of the task, is refused too, because the
command does not show the task. Orca's own instructions leave `--to` out.

### Other agents and scripts

The `session-mail` command (in `~/.local/bin`, which has to be on your `PATH`) sends to a session from any shell, so an agent that is not Claude Code can report to one:

```bash
session-mail list
session-mail send "laptop/Fix the login bug" --from gemini-review "The review is done: 2 findings in review.md"
git diff --stat | session-mail send "laptop/Fix the login bug"
```

Such a sender has no session, so the message says that nobody can reply to it.

## What the receiver sees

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
