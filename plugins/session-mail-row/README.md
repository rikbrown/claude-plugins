# session-mail-row

Mail from the [`session-mail`](../session-mail/README.md) plugin enters a Claude Code session as a long prompt. This mod
draws it as one dim line for each message:

```
› Prompt from the session-mail plugin
✉ laptop/Fix the login bug [1a2b3c4d]: The migration is done. Run the tests again and tell me if the …
```

ctrl+o shows the full text. Claude reads the same text as without the mod.

It is a separate plugin because Claude Code skips a plugin's own render hook on a prompt that the plugin submitted.

It is a Claude Code **mod**: a plugin of function hooks. Mods are an early-access feature, so a Claude Code update can
change the API under it. Tested on Claude Code 2.1.352.

## Install

An install or an update of `session-mail` also installs this plugin. In sessions that are already open, run
`/reload-plugins`.
