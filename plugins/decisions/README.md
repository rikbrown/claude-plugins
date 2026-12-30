# decisions

Claude acts on its own recommendation and logs the choice. It asks you only for a **stop**: a change that reaches users,
data, people outside, the budget, privacy or one of your rulings. The plugin keeps a ledger of the stops, a log of the
choices with a digest page, a list of the acts that only you can do, links to the pages of the epic, and the answers that
Claude gives you.

## Stops

- Claude raises a decision with the `decisions` tool: title, full text, options, a recommendation, the clause that makes
  it a stop, and one sentence that says why the clause applies. The six clauses are `CLAUSES` in
  [`log/contract.ts`](log/contract.ts), the one place that words them. A seventh reason, `direction`, is the one
  direction check of an epic, with a page of pictures.
- Each raise says what waits on the ruling, in `holds`: the pull requests and the work, or `nothing`. `live` marks a
  fault that is live in production for users outside the staff. The card stores both in its text, as a title that starts
  with `LIVE:` and a last body line `Holds: …`, so a session with an older version shows them too. A session can also
  write these forms in place of the fields.
- Open cards have one order in the pane, the band, `list` and the digest: live, then the cards that work waits on, then
  the cards that hold nothing, each oldest first. A card with no `Holds:` line counts as one that work waits on.
- A raise that names a pull request (`#12`) or a ticket (`ENG-34`) lists the open cards of other sessions that name the
  same one, with their age, and says which card stays: a live one, then the earlier one. It looks in the ledgers of this machine and in
  the log of every epic. The raise is not refused: two questions about one pull request can both be right.
- The result of a raise or an update that makes a card live tells Claude to ring for that card alone, and to build the
  fix first.
- A raise with no clause is refused. The refusal gives Claude the clause test, and says to act and log if no clause
  applies. A subagent cannot raise: it reports the stop to its session.
- The tool gives the IDs (`D1`, `D2`, …), so Claude cannot use an ID that the ledger does not have.
- The transcript draws each raised decision in full at the call, with its clause and its options as `D3a`, `D3b`.
- The band above the prompt counts the open stops and shows their IDs. Click one to open it in the pane and jump to it.
- The **Decisions** pane lists the open decisions. Ruled and withdrawn decisions are hidden until you click the
  `▸ Ruled` or `▸ Withdrawn` heading. Click a row to scroll the transcript to where Claude last raised or changed it,
  and to show or hide its full text. Click an option to put `D3a ` in the prompt. The pane closes when the last open
  decision or yours item closes, unless it lists an unread look line, a reply or a message with `later`.
- The tool's `list` gives Claude the open decisions in full and the 5 latest closed ones in one line each. Claude asks
  for older closed decisions with `before`, and for a decision in full with `ids`.
- `/decisions` shows or hides the pane. `/decisions D3` shows D3 and jumps to it. `/decisions L14` shows a look line, and
  `/decisions Y3` a yours item.

## Yours

Some acts no agent can do: a command that only a person runs, a sign-in, a message that you send yourself, a payment, or
access that only you have.

- Claude lists such an act with the action `yours`: a title, the exact step, what waits on it, and which of the five
  reasons applies (`command`, `sign-in`, `message`, `payment`, `access`). The step must have the form of its reason: a
  command line, a URL or a host, `To <recipient>:` and the text, a URL or an amount, or `<system>:` and what to do there.
- An item is one act that is already decided. A title that is a question and an item with options are refused: that is a
  stop, or a choice of Claude's own. An item is no approval.
- The band shows `☐ 2 yours`, and the pane lists the items under **Yours**, those that hold work first. Click a row to see
  its step. The button under it puts `Y3 done ` in the prompt.
- Claude closes an item with `yours-done`: `did` or `dropped`, with no text. An answer to a question goes elsewhere.
- A call with the step of an open item lists nothing new: the item takes the new title and what it holds now. Claude rings
  only when an item starts to hold work.
- The IDs (`Y1`, `Y2`, …) never start again in a worktree. A closed item stays for 7 days.

## The log and the digest

Each session and subagent logs a choice that had a second option: what it did, why, the other option, how to undo it, the
reference and the kind. A line makes no card and no ring.

A **look line** is a choice that you would want to see before the next digest. Claude sets `look` on it. A red line is one
too, with no flag. It is a finished choice, not a question: nothing waits for your answer.

- The band shows `◎ 3 look`, and the pane lists the unread look lines of the epic under **Look**, from each session and
  machine that logs to it, with the session and the age.
- Click a row to see why, the option not taken and the undo. The line is then read, in each session of the epic. Click it
  again and it leaves the pane.
- A look line gets its number when it is logged. The button under it puts `L14: ` in the prompt. Claude records your words
  with `rule`, as for a line of a digest.
- The plugin reads the look lines in the background: at the session start, after a prompt and after a turn, once a minute
  at most, and at once after a look line or a ruling of this session. No prompt waits for the log.

The log of an epic is a directory of small files, `<root>/<epic>/acted/`, that sessions on several machines share. The
epic is a path such as `shop/previews`: Claude gives it once, and the plugin keeps it for the worktree. The root is
`~/.shared`, or `DECISIONS_LOG_ROOT`. It must hold the file `.agent-share-ready`, which tells a mounted share from an
empty mount point. To use a local directory as the root, make that file in it once.

- `decisions-log digest` builds one static page and publishes it with your command: live open stops first, then
  the look lines with the red ones on top (an owner waiver, drift from the plan, an eval that blocks), then the lines that you are most likely to change,
  then the routine ones, then the other open stops of every session of the epic. A new or changed line has its
  screenshot. Earlier digests are folded below. The head counts the look lines of each session in the whole epic, and
  those that got a ruling: many look lines with few rulings show that a session uses `look` too much.
- A line stays new until a digest that shows it is published. When nothing changed, no page is built. One digest of an
  epic runs at a time.
- Each line has a number. Answer with it, such as "L14: undo it". Claude records your words with `rule`, and the next
  digest shows the line struck through.
- When the root is missing, or does not answer in 25 seconds, the tool keeps the record in the plugin's store and writes
  it at the next call, or at the next session start on that machine. A record that the log can never take, such as one
  with an unreadable picture, is refused with the reason.
- An `update` that names another epic moves the decision: the log of the first epic shows it as withdrawn.

The same log from a shell. Claude Code puts `decisions-log` on the PATH of its Bash tool; elsewhere use the full path of
`bin/decisions-log`. `add` reads one line for each field on stdin, and `rule` reads the words of the person. Keep the quotes
of `'EOF'`: without them the shell runs a backtick or a `$(…)` of the text.

```sh
decisions-log add --epic shop/previews <<'EOF'
kind: naming
did: Kept the short label
why: It fits on a phone
other: The long label
undo: Revert #12
ref: #12
visible: true
screenshot: /tmp/label.png
EOF
decisions-log rule --epic shop/previews L14 <<'EOF'
undo it
EOF
decisions-log show --epic shop/previews L14
decisions-log stops '#12' ENG-34
decisions-log looks --epic shop/previews
decisions-log read --epic shop/previews L14
decisions-log link --epic shop/previews Ledger https://example.test/ledger
decisions-log link --epic shop/previews Ledger
decisions-log links --epic shop/previews
decisions-log digest --epic shop/previews --publish 'publish-page "$1"'
```

A line of `add` can also have `look: true`. `stops` prints the open stops of every epic that name one of the references,
and `looks` the unread look lines, both as JSON. `read` marks look lines as read. `link` with no URL removes
the link, and `links` prints the links of the epic as JSON. The yours list has no shell form.

`digest` runs the publish command with the directory of the page as `$1`, so a scheduled job needs no Claude session. The
lines count as shown only when that command exits 0. The command and its child processes end after 5 minutes, or at a
signal, and the directory is deleted. The output names each record that is not readable and each missing picture. `--help` prints each field.

Exit codes: 0; 2 for a refused input; 75 when the root is missing or does not answer, so log again later; 1 for another
error, such as a publish that failed or another digest that still runs.

| Variable | Use |
| --- | --- |
| `DECISIONS_LOG_ROOT` | The root of the log. Default: `~/.shared` |
| `DECISIONS_LOG_TIMEOUT_MS` | The time limit of a command. Default: 25000. The build of a digest gets 5 times that, and its publish 12 times |
| `DECISIONS_LOG_NODE` | The Node to use. Default: Homebrew's, then the one on the PATH |

The command needs Node 22.18 or later.

## Page links

An epic has pages that you open often, such as its progress page and the page of its digests. The band above the prompt
shows them at its right end, in each session of the epic: `Ledger ↗ · Choices ↗`. A name opens its page as your terminal
opens a link, such as with a ⌘-click or a Ctrl-click.

- The coordinator of the epic registers a page once with the action `link`: a `name` of at most 20 characters and an
  https `url`. The same name replaces the URL, and an item with no `url` removes the link. `list` gives Claude the links.
- The digest page needs no call. `digest` records the last line of the publish command's output that is an https URL, and
  the page gets the name `Choices`. A publish that prints none keeps the earlier URL. A registered link with the name
  `Choices` takes its place.
- The band shows the registered links in the order of their registration, then `Choices`. It has at most three places.
  With more links, the last place is a count, such as `+2`, that opens the pane. When the terminal is narrow, the links
  leave the band before a stop, a look, a yours or an unread count.
- The links stay in the band when nothing else is open.
- The pane lists the links first, under **Pages**, with the full URL. `Choices` also has the number and the time of the
  latest digest, and the count of the lines since. Links do not open the pane and do not keep it open.
- A link makes no ring and has no ID and no unread count. The plugin reads the links with the look lines.

## Replies

Claude often answers a question and then does several screens of other work, or answers it later in a turn that a finished
agent starts, so the answer is hard to find.

- Each prompt that you write is a message with an ID (`M1`, `M2`, …), also one that you type while Claude works, and one
  that runs a skill. The model sees the ID beside the prompt, with a cue that asks for the `reply` tool. A
  notification, a scheduled prompt, a prompt of another session and a prompt that a plugin submits are no messages.
- Claude answers a message with the `reply` tool, from any turn of the session. `to` names the message, or several. With no
  `to`, the reply goes to the message that started the turn. In a turn that you did not start, it goes to the only open
  message, else to the only one with `later`. In each other case the tool refuses, and lists the messages that it can take.
- The transcript draws a reply between two cyan rules, as bright text on a dark teal background, with no side borders or
  padding, so a copied line holds only its text. The top rule names the ID and the first line of your message. Headings,
  lists, and bold, code and links in a line are drawn. Code blocks and tables draw as markdown. Italics and nested
  formatting show as written.
- When the answer waits on work, Claude calls the tool with `later`, a line that says what it waits on. The transcript
  draws one dim line. The pane lists the message first, with that line and its age, until Claude replies or you
  click **Dismiss**. The model gets the list again after a compaction and after a restart.
- A message that holds only option names, such as `D3a D4b`, is a ruling and takes no reply.
- The last text of a turn is no reply. A turn that ends with neither a reply nor `later` leaves the message with none: the
  pane shows it dim, and a click jumps to the last text of that turn, which can hold the answer.
- The band above the prompt shows `↳ 2 unread` while a reply is unread. A click opens the pane. If the terminal is too
  narrow for the pane, the click jumps to the oldest unread reply.
- A reply stays unread until you jump to it. One exception: when a turn ends with a reply, or with at most 600 characters
  after it, your next prompt marks that reply read, because it was at the bottom of the screen. A later turn, such as
  one that a finished agent starts, keeps it unread.
- The pane lists the latest 30 messages of the session under **Replies**. Click a row to jump to the reply and to show or
  hide its text. `/decisions M7` does the same.
- `ctrl+x r`, or `/next-reply`, jumps to the oldest unread reply. With none unread, it jumps to the newest reply, then
  to each older one in turn, and wraps round. If the transcript cannot jump to the reply, the pane shows it. The hint line under the prompt shows `↳ ctrl+x r`, cyan while a reply is
  unread; a click does the same. Claude Code gives a plugin no keybinding action of its own, so the button borrows
  `diff:nextFile`, which only the diff dialog handles. Bind the chord under `Global` in `~/.claude/keybindings.json`:
  `"ctrl+x r": "diff:nextFile"`. While the diff dialog is open, the chord goes to the next file there.
- Text that Claude writes before a tool call in the same turn draws dim. The last text of a turn and the reply boxes
  stay at full brightness.
- The tool's `list` also gives Claude the messages that have no reply, and counts the messages with a reply, with `later`
  and with neither.

One ledger for each worktree (the session's project root), kept across sessions, `/clear` and restarts. A ruled or
withdrawn decision stays for 7 days. The IDs start again at `D1` when the ledger is empty. The yours list is kept beside it.

It is a Claude Code **mod**: a plugin of function hooks. Mods are an early-access feature, so a Claude Code update can
change the API under it. Tested on Claude Code 2.1.352.

## Install

```
/plugin marketplace add rikbrown/claude-plugins
/plugin install decisions@rikclaude
```

Pick **user** scope.

## Limits

- The pane docks beside the transcript only in the fullscreen layout (`"tui": "fullscreen"`). Claude opens it when it
  raises a decision only if the terminal is wide enough for a sidebar; otherwise the band shows the IDs and `/decisions`
  opens the pane at any width.
- A jump works only in the fullscreen layout, and only to a row in this session's transcript. A decision that a
  subagent or an earlier session raised has the full text in the pane but no row to jump to.
- Messages and replies belong to the conversation: a restart, `--resume`, a fork and a compaction keep them, and `/clear`
  starts with none. Those of version 0.4.0 are not kept. A reply from a subagent is refused.
- The tool cannot tell an answer from an acknowledgement or a progress note. The counts of `list` show how Claude uses it.
- Text that another program types into the terminal counts as yours.
- The plugin keeps at most 10,000 characters of one message, and about 50,000 of all messages that wait on no answer. It
  drops those with a read reply or none first, the oldest first. A reply that it dropped has no box: the transcript shows
  the tool call. Only when more than about 90,000 characters are left does it cut the longest texts.
- The dim text needs the rows from the time that the mod is loaded: the text of a turn that runs while the mod loads or
  reloads stays bright. A reply at the bottom of the screen at a reload or a restart stays unread until you jump to it.
- The tool cannot know whether a clause is true. The digest shows each stop with its clause and its reason, and counts the
  raises of the epic by clause.
- The search at a raise matches `#12` of two repositories, and shows 5 cards at most. Two machines that raise at the same
  moment can miss each other. When the log does not answer in 25 seconds, the result says that it was not searched. A
  card that version 0.3.0 wrote is matched on its title only.
- The tool cannot see whether a text is a question. It refuses a look line, a red line and a yours title that end with
  `?`, and a step with the wrong form. It takes "Kept A pending your approval". The form of a step catches only a plain
  mistake: "confirm the plan" passes as a command, and "To decide: which one" passes as a message.
- Only the session that you talk to keeps the yours list. The plugin refuses a subagent, but it cannot tell a builder
  session from yours: the description of the tool states the rule.
- The band shows a look line of another session at the next prompt or the next turn of this one, not before. One that
  waits for a missing root is not in the band until it is written. The pane shows the newest 30 unread ones.
- A session with version 0.5.0 or earlier does not know look lines and the yours list. It logs a line without `look`, and
  its red line is in the digest but not in the band. Its digest shows a look line as a normal one, and a ruling that it
  records does not mark the line read. It cannot change or delete the yours list.
- A session with version 0.6.0 or earlier shows no links and drops a link that waits for a missing root. Its digest
  records no URL, and `Choices` keeps the number of the last digest of a newer version. A new link of another session is
  in the band at the next prompt or the next turn of this one.
- A terminal without hyperlinks shows the URL after the name of a link, and cuts it at the edge of the band. The plugin
  does not check that a URL answers, and does not say how old a registered link is.
- The standard output of the publish command is a pipe, not the terminal: a tool that draws colours or a progress bar
  only on a terminal leaves them out. Only this output is searched for the URL: add `2>&1` when the command prints the
  URL as an error text.
- An older session that replaces the title or the body of a card can remove `LIVE:` or `Holds:`.
- While the root is missing, a second direction check of an epic is raised. The log refuses it when the root is back, and
  the next result says so.
- When something ends the `digest` command with SIGKILL, its publish command goes on with no time limit.
- An open stop of a deleted worktree leaves the digest at the next session start on its machine.
- Two sessions in one worktree share the ledger. A session reads the other's changes at its next prompt.
