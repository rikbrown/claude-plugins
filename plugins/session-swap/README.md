# session-swap

This mod keeps the transcript of a long Claude Code session small. It refuses a tool call that would store a large file
in the transcript again, and tells Claude which call to make instead.

It is a Claude Code **mod**: a plugin of function hooks. Mods are an early-access feature, so a Claude
Code update can change the API under it. Tested on Claude Code 2.1.358.

## Install

```
/plugin marketplace add rikbrown/claude-plugins
/plugin install session-swap@rikclaude
```

Pick **user** scope. In sessions that are already open, run `/reload-plugins`.

## Why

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

## What it refuses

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

## Settings

Change them in `/plugin` or `/config`:

| Setting | Default | |
| --- | --- | --- |
| `maxKilobytes` | `256` | A larger file is refused |
| `guardedDirectories` | `["~/.shared"]` | The directories to check, with everything below them |

## Limits

- The mod reads the size of the file on disk before the call. A Write that turns a small file into a large one runs, and
  the next Write of that file is refused.
- A tool of an MCP server that writes files is not checked.
