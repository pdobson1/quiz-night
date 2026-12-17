# Quiz night

A live pub-quiz page that runs as a Claude artifact. Each team fills in answer sheets on their own screen. The host writes rounds, sends questions (all at once or one at a time), auto-marks against stored answers, reveals answers and shows a leaderboard.

Everything is in `index.html`. It saves quiz data with the artifact `db` capability, identifies the viewer with the `user` capability, and stores question pictures with the `assets` capability.

## Capabilities to declare

The page doesn't work until these are declared on the artifact (`declare_capabilities`). These are the current settings, for a personal account where teams are invited by email as Editors:

```json
{
  "db": {
    "rules": [
      { "path": "live",         "read": "view",     "write": "admin" },
      { "path": "draft",        "read": "admin",    "write": "admin" },
      { "path": "teams",        "read": "admin",    "write": "admin" },
      { "path": "teams/{self}", "read": "interact", "write": "interact" },
      { "path": "lock",         "read": "admin",    "write": "owner" }
    ]
  },
  "user": {},
  "assets": {},
  "room": {}
}
```

## Where data is saved

| Path | What it holds | Who writes it |
|---|---|---|
| `live/state` | Sent rounds (questions only), which round is open, questions shown so far, marks, auto-mark flags, revealed answers, revealed rounds, team names | Host |
| `draft/rounds` | Draft rounds with stored answers and picture ids, encrypted with the host password (AES-GCM, key from PBKDF2) once a password is set | Host |
| `draft/import` | Rounds staged in plain text (e.g. written by a tool that has no host password), plus optional `set` (per-round `bonus`/`wipeout` flags), `last` (round ids to move to the end) and `drop` (exact question lines to remove from a round). The host screen merges them into `draft/rounds` once unlocked, then deletes this document | Anyone with database write access; cleared by the host |
| `teams/<code>` | One document per team: name, answers, handed-in rounds. `<code>` is the team's 6-character rejoin code | That team |
| `lock/host` | Salt and PBKDF2 check value for the host password | Owner |

## Moving to an Enterprise account

On an Enterprise plan, players are members of your organization, so they can be **Contributors** instead of Editors. Contributors can save answers but can't publish the page or change the quiz controls.

1. Publish `index.html` as a new artifact from the Enterprise account. The quiz data doesn't move with it: write the rounds again.
2. Change the rules:
   - `teams`: `write` from `admin` to `interact`, so Contributors can save answers.
   - `draft`: `read` and `write` to `owner`, unless co-hosts are Editors.
   - With drafts restricted like this, the host password and encryption are optional.
3. Optional: key team documents on `user.id()` instead of rejoin codes. A team then gets its sheet back on any device it signs in on.
4. Invite players as Contributors, or share the page with the whole organization at Contributor level.
