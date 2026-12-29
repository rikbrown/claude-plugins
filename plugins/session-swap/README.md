# session-swap

Two tools against the large transcripts and the memory use of Claude Code sessions that run for days:

- **`session-swap`**, a command that compacts a session and starts it again in a new process in the same Orca
  tab, with a small transcript.
- **A guard** that refuses a tool call that would store a large file in the transcript again, and tells Claude which call
  to make instead.

It is a Claude Code **mod**: a plugin of function hooks. Mods are an early-access feature, so a Claude
Code update can change the API under it. Tested on Claude Code 2.1.358 on macOS.

## Install

```
/plugin marketplace add rikbrown/claude-plugins
/plugin install session-swap@rikclaude
/plugin install self-compact@rikclaude
```

Pick **user** scope. In sessions that are already open, run `/reload-plugins`. The command needs Orca, Node.js 22.18 or
later, and [self-compact](../self-compact/README.md) 0.5.0 or later. The guard needs none of them.

## Swap a session

Claude can run `session-swap` in its shell. For your own terminal, link it once:

```bash
ln -s ~/.claude/plugins/marketplaces/rikclaude/plugins/session-swap/bin/session-swap ~/.local/bin/
```

Run it on the machine that hosts the session, with the session's name, its ID or the start of its ID:

```bash
session-swap "Fix the login" --dry-run
session-swap "Fix the login"
```

```
Compacting "Fix the login" (<old ID>). Transcript 134.2 MB, memory 619.9 MB.
Ending process 49235.
Starting the new session in the same tab.
Done.
  Old process    49235 ended
  New session    "Fix the login" (<new ID>), process 65144, same tab
  Transcript     134.2 MB before, 0.3 MB now
  Memory         619.9 MB before, 344.9 MB now
  Schedules      1 of 1 scheduled prompt and 0 of 0 monitors set
  Environment    each variable is there
  Session mail   a test letter to laptop/Fix the login arrived
```

| Option | |
| --- | --- |
| `--dry-run` | Print the plan and change nothing |
| `--instructions <text>` | What the summary of the compaction keeps and drops |
| `--prompt <text>` | A prompt that the new session starts with |

A session can swap itself: "swap yourself, then carry on with step 3". The command then returns at once, the swap starts
when the turn ends, and its output goes to the log file that the command names. Without `--prompt`, the new session
waits for you.

Exit codes: 0 done, 1 refused and still in its old process, 2 wrong use, 3 started again with problems, 4 ended and not
started again. With 4, the output names a file that starts the session again, and a file with its scheduled prompts and
monitors.

### When it refuses

It names each reason, and changes nothing:

- The session runs a turn, a subagent, a background command or another background task, or waits for an answer. When it
  has queued prompts, it also gives their text.
- Its prompt box holds text that you did not send.
- It runs a monitor that started before the mod loaded and whose command is longer than 1,000 characters. Claude Code
  gives the mod only the start of such a command.
- session-swap loaded in it after a turn, for example with `/reload-plugins`, and no turn has ended since. The mod does
  not know its tasks and effort yet. Send it a prompt, then try again.
- It is not in an Orca tab on this machine, or it runs in tmux, screen or Zellij.
- It was not started from the prompt of zsh or bash. A script or `bash -c` leaves no prompt to start it again.
- It was started with a flag that this version does not know.

It checks again after the compaction. A turn that started in between can finish first, for up to 30 minutes. If another
reason to refuse is there then, the session stays in its old process, compacted.

### What it does

1. It compacts the session with self-compact.
2. The mod in the session stops prompts from entering, and gives the scheduled prompts and the monitors with their exact
   text. A copy goes to `~/.local/state/session-swap`, and is removed when they are all set again. A prompt that comes
   from now on and that nobody typed, such as a letter or a scheduled run, goes to the new session.
3. It ends the process with SIGTERM. When the shell of the tab is ready, it types the new command there:
   `claude … --resume <old ID> --fork-session`, with the name, model, effort and permission mode that the session had
   last, and with the other flags that it was started with.
4. The new session sets the scheduled prompts and monitors that it does not have. A run that was due during the restart
   comes one to two minutes later, but Claude Code itself handles a missed run of a durable schedule. A monitor starts
   with its full time limit.
5. It checks the new session, and prints the result.

If the new session does not start, the command starts the old one again in the same tab, under its old ID.

It never deletes, moves or edits a transcript. The compaction adds its summary to the old one, as `/compact` does.

### Session mail

With [session-mail](../session-mail/README.md) and its command on PATH, session-swap sends a test letter to the session's
old address and waits for it to arrive. The letter asks for nothing, but the new session spends one short turn on it. If
session-mail did not list the session before the swap, no letter goes out.

### Limits of the command

- The new process gets the environment of the tab's shell. A variable that you set only on the command line of the old
  session is lost, and the check names it. The command compares names, never values.
- The effort is that of the last finished turn.
- What you type in the tab during the restart is lost: Ctrl+C clears the line before the new command is typed. A line that
  you end with Enter runs in the shell.
- Inline JSON of a start flag, such as `--settings '{…}'`, is hidden in the output, but the command that it types in the
  tab has it in full.
- Files that the summary refers to are attached again, as after each `--resume` of a compacted session.
- The mod looks for a request of the command once a second, in interactive sessions only.

## The guard

Claude Code stores the result of each tool call in the session's transcript, and the result of a Write holds the whole
file. A session that rewrites a notes file of a few megabytes all day gets a transcript of many gigabytes. The memory of
its process grows too.

Measured on Claude Code 2.1.358, each row in one interactive session:

| Calls | File | Growth of the transcript |
| --- | --- | --- |
| 20 `write()` calls in a Code Mode script | 3.4 MB | 139 MB |
| 1 NotebookEdit | 320 KB | 0.6 MB, two copies of the notebook |
| 20 `edit()` calls in a Code Mode script | 3.4 MB | 0.1 MB |
| 20 appends in the shell | 3.4 MB | no copy of the file |

The mod refuses **Write** and **NotebookEdit** when all of these are true:

- The file exists. A new file is stored once, so it can have any size.
- It is larger than 256 KB.
- Its real path, with each symbolic link followed, is below a guarded directory. The default is `~/.shared`.

A `write()` call in a Code Mode script is a Write, so the mod refuses it too, and so does a subagent's call.

The refusal tells Claude to change lines with Edit, to append with a shell heredoc, or to start a new file. For a
notebook, it names a short script.

**Edit is allowed.** Its result stores the lines that changed. It also stores the whole file when the file is small: in
the test, at 8 KB but not at 16 KB. A later version of Claude Code can change that. To measure it again, edit a large
file in a test session and compare the size of its transcript before and after.

If the mod cannot check a file, for example because a directory does not answer, the call runs.

### Settings

Change them for the guard in `/plugin` or `/config`:

| Setting | Default | |
| --- | --- | --- |
| `maxKilobytes` | `256` | A larger file is refused |
| `guardedDirectories` | `["~/.shared"]` | The directories to check, with everything below them |

### Limits of the guard

- The mod reads the size of the file on disk before the call. A Write that turns a small file into a large one runs, and
  the next Write of that file is refused.
- A tool of an MCP server that writes files is not checked.
