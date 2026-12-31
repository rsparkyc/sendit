---
name: closeout
description: Drive the current session to a clean close and give a definite YES/NO on whether it can be closed. Checks that this session's work is merged, green in CI, deployed, correct on the live site and documented, and that its agents, watchers, servers and worktrees are gone and their disk space freed. Anything new that comes up is filed as a GitHub issue, not done here. Use when the user says "close out", "wrap up", "can I close this session", "get this to where we can close it", "are we done", "ship it", "ready to close", or invokes /closeout.
---

# Closeout

The goal is to **close this session**. Finish what it started, check it, and give one verdict. Don't take on anything new.

This is for the main session. A subagent closes out as its brief says (CLAUDE.md, "Briefs").

## Rules

1. **Scope is this session's work only.** Other sessions share this repo: their branches, PRs, worktrees, processes, leases and `tailscale serve` entries are not yours. Never commit, merge, remove, stop or "tidy" them. If you can't tell whose something is, leave it and ask in one question at the end.
2. **No new work.** Bugs, ideas and gaps found along the way go through step 4, even if they look small. The only exception is a small fix to something *this session* broke or left half-done that blocks a check.
3. **Authority.** Invoking /closeout is the authorization to commit, push, open PRs, queue this session's finished PRs with auto-merge, and let them deploy; don't ask. It does not cover what CLAUDE.md reserves for the owner: deleting data, AWS resources that aren't sendit's, the `ui-exception` label. Nor does it cover a hand deploy, a release (`version_change_acknowledged`) or a `reverify` that writes, unless the owner already approved that one in this session.
4. **Check, don't assume.** Every ✅ needs evidence from a command run in this closeout (output, URL, commit hash), not "we did that earlier" and not a subagent's report alone.
5. **CLAUDE.md still applies.** Code fixes, test runs and builds go to a subagent in its own worktree, heavy commands under `scripts/lease.sh`.

## Steps

### 1. Inventory
List what this session made, from the conversation (including before a compaction) and from the repo:

- `git fetch --prune`, then `git status -sb` in the main checkout and `git worktree list`
- `gh pr list --state all --author @me -L 30 --json number,title,headRefName,state,isDraft,autoMergeRequest`; every session's PRs have the same author, so the conversation decides which are this session's
- agents, background shells, Monitors, scheduled wakeups, dev and preview servers, `tailscale serve` entries
- issues it worked on or filed, memory it wrote

A dirty or untracked file in the main checkout is usually another session's: say so in one line and leave it.

### 2. Run the checklist
Only for what this session touched; mark the rest N/A.

**Committed and merged**
- Each of this session's worktrees is clean (`git -C <worktree> status --short`) and has no unpushed commits (`git -C <worktree> log --oneline @{u}..`; if the upstream is gone because the PR merged, use `origin/main..`).
- Each PR is merged: `gh pr view <n> --json state,mergedAt,mergeCommit`. Finished but not queued: `gh pr merge <n> --merge --auto` (never squash or rebase).
- Not to be queued: a draft, an experiment marked "do not merge", or a fix for a bug the owner reported that they haven't tried yet. Close it with a reason if this session is done with it; otherwise the owner's answer is Blocking.
- A PR that is queued but not merged is **NOT YET**: CI can still fail, and nobody would be watching. Wait for it with one background watcher, fix what fails, then go on.

**Tests**
- The evidence is GitHub's "CI passed" on the PR's last commit (`gh pr checks <n>`). Don't rerun the suites locally.
- Read what the subagents said they did **not** run. If it matters and CI doesn't cover it, have it run now.

**Deployed**
- A documentation-only change (`*.md`, `docs/`) deploys nothing: N/A.
- Automatic deploys are a job inside main's **CI** run; the "Deploy" workflow lists only manual ones. A green deploy job may also have skipped itself because a newer commit superseded it, so look at its "Deploy the site" step. This prints the latest deploys that really happened, newest first:

  ```sh
  { gh run list --workflow ci.yml --branch main --event push -L 12 --json databaseId
    gh run list --workflow deploy.yml -L 3 --json databaseId; } |
    jq -rs 'add | .[].databaseId' |
    xargs -P 5 -I{} gh run view {} --json url,jobs --jq '.url as $u | .jobs[] | select(any(.steps[]; .name == "Deploy the site" and .conclusion == "success"))
      | "\(.completedAt) \(.name | split(" ") | last) \(.conclusion) \($u)"' | sort -r
  ```

  The top line must say `success` (that includes the live smoke check and, except after a physics change, the verifier's verdicts), and its commit must contain this session's merge: `git merge-base --is-ancestor <merge commit> <deployed commit>`.
- Not there yet: wait for the run. Main red or the deploy failed: find out whether this session's change caused it. If so, fix it; if not, name the run and what blocks it, and the verdict is NOT YET.
- `infra/*.yaml` changed: it needs a hand deploy (README, "Deploy by hand"). A changed physics or mission version: the release is finished only when its `reverify` commands report `written: 0` and `skipped: 0` (README, "Release: …").

**Live site correct**
- The site is `gh variable get SITE_URL --env production`. Check this session's change itself there, not just that the page loads: in the browser for anything visible, with curl for the API. The deploy's smoke check does not look at it.
- For a bug the owner reported, their own check is the proof. If they haven't confirmed the fix, say so under "Later, for you" with what to try.

**Issues**
- Issues this session fixed are closed (`gh issue view <n> --json state`); partly done ones have a comment saying what is left.

**Docs and memory**
- `CLAUDE.md`, `README.md`, `docs/` and skills: whatever describes behavior this session changed is updated, and nothing now says something false. A doc fix is a PR like any other, so do it before waiting on the others.
- Memory: save what was learned and isn't obvious from the repo; fix or delete memories this session proved wrong.

**Nothing left running** (last, once the waiting is over)
- `TaskStop` every agent, background shell and Monitor this session started, and end its loops and scheduled wakeups, so `/exit` doesn't report running work.
- Remove this session's `tailscale serve` entries (`tailscale serve --tcp=<port> off`), then stop their servers. Keep one only if the owner is still using it, and name it in the report.
- For each merged worktree, after checking it's clean and `git merge-base --is-ancestor <branch> origin/main` succeeds: `git worktree remove <path>`, then `git branch -u origin/main <branch>` and `git branch -d <branch>` (without the first, `-d` compares with the main checkout, which is often behind, and refuses). Never `--force` or `-D` to get past a refusal: find out what is unmerged.
- Before removing any worktree, look at its ignored files too: `git -C <worktree> status --short --ignored`. Removal deletes them without a word, and "clean" doesn't count them. Build output can go (`node_modules`, `dist*`, `core/target`, `core/fixtures/generated`, `public/core`, `public/textures`, test results); move anything else, such as `campaign-solve-logs/` or `pilot-flights.jsonl`, somewhere durable or ask.
- Worktrees of work this session dropped (a closed PR, an experiment, no PR at all): show what would be lost, `git -C <worktree> status --short` and `git log --oneline origin/main..<branch>`. Nothing in either: remove it as above. Otherwise ask the owner, naming the commits and files, before `git worktree remove --force` or `git branch -D`. The question goes under "Later, for you" and doesn't block closing.
- Check with `ps` for leftover `sleep`/`until` loops, `gh ... --watch`, Playwright browsers, `vite`, `cargo` and `node`, and with `scripts/lease.sh status`. Stop only what this session started; if you can't tell, name it in the report.

**Disk space** (after the above)
- Note sizes with `du -sh` before removing a worktree or scratch folder, and report the total freed. Removing a worktree also frees its `node_modules` and `core/target`.
- This session's scratchpad (the exact path is in its own instructions; never its parent, which holds other sessions'): look at what is in it, move anything the owner was given or may want somewhere durable, check that nothing still runs from it or is served from it, then delete its contents. If it holds a git worktree, remove that with `git worktree remove` first.
- Other sessions' worktrees: remove none. List the ones that look finished, meaning unlocked, clean, on `main`, with no process in them and no file changed for a day:

  ```sh
  procs=$(lsof -a -d cwd -Fn 2>/dev/null; ps -axwwo command)
  git worktree list --porcelain | awk '/^worktree /{w=substr($0,10)} /^HEAD /{h=$2} /^locked/{l=1} /^$/{if(!l)print h"\t"w; l=0}' |
    tail -n +2 | while IFS=$'\t' read -r h w; do
      git merge-base --is-ancestor "$h" origin/main || continue
      [ -z "$(git -C "$w" status --porcelain 2>&1)" ] || continue
      case "$procs" in *"$w"*) continue;; esac
      [ -z "$(find "$w" -name node_modules -prune -o -type f -mtime -1 -print 2>/dev/null | head -1)" ] || continue
      du -sh "$w"
    done
  ```

  Put the count and total size in one line under "Later, for you". Only when the owner says yes, run it again and remove what it still lists, after the ignored-files check above.

### 3. Fix only what's in scope
Do the in-scope items right away, then re-run their check. Don't ask about them first.

### 4. Clear the leftovers
The owner won't have this context later, so every leftover costs them reading time. For each out-of-scope item, in this order:

1. **Just do it** if it's tiny, safe and clearly correct, and needs no code change (closing a finished issue, removing this session's test data). List it under "Also cleaned up".
2. **Drop it** if it doesn't matter, is covered elsewhere, or will happen anyway.
3. **Ask the owner** if all that's needed is a decision or action only they can take: under Blocking if this session's work depends on it, otherwise under "Later, for you". First check that it's still open (the PR, the issue, the live site), not what the conversation last said.
4. **File an issue** for real work: search first (`gh issue list --state all --search "..."`), then `gh issue create` with the `bug` or `enhancement` label. Write it for someone with no context: the problem, files and commands, what's known or ruled out, what "done" means. The repo is public, so no private details.

### 5. Report
End with exactly this shape, leaving out empty sections:

```
## Closeout: CAN CLOSE ✅   (or: CLOSE, FOLLOW-UPS 🟡 / NOT YET ❌)

<one line matching the verdict: "Close this session now. Nothing else to do." / "Close this session now. The items below are separate; pick them up whenever." / "Don't close yet: <what's left>.">

**What we finished:** <two plain sentences on the outcome: what changed, what the owner now has; no commands, checks or N/As>

| Check | Status | Evidence |
|---|---|---|
| Merged | ✅ | #123 as abc1234 |
| Tests | ✅ | "CI passed" on #123 |
| Deployed | ✅ / N/A | def5678 contains abc1234, <run URL> |
| Live site | ✅ / N/A | <what was looked at and seen> |
| Issues | ✅ / N/A | #120 closed |
| Docs & memory | ✅ | README updated in #123 |
| Nothing left running | ✅ | 2 agents stopped, 2 worktrees removed, `ps` clean |
| Disk space | ✅ | 1.4 GB freed (2 worktrees, scratchpad) |

### Blocking (only if NOT YET)
- What's left, and exactly what's needed from the owner to clear it.

### Not from this session (left alone)
- One line.

### Also cleaned up
- <leftovers resolved during closeout, with evidence>

### Later, for you
- <plain-words to-do that this session's work doesn't depend on>

### Filed for later
- #130 <title>: <one plain sentence on what's wrong and why it matters>
```

Pick exactly one verdict:
- **CAN CLOSE ✅**: every applicable row is ✅ with evidence, and there is nothing under "Later, for you" or "Filed for later".
- **CLOSE, FOLLOW-UPS 🟡**: the same, but there are later to-dos or filed issues that are separate from this session's work.
- **NOT YET ❌**: something this session's work needs is still open (a red or unfinished CI run, an unmerged PR, a deploy that hasn't happened, an answer from the owner).

If an item is needed for *this* session's work to be correct, it's Blocking and the verdict is NOT YET, never a follow-up. Once the owner answers a Blocking item, finish and re-run the report.
