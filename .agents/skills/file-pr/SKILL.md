---
name: file-pr
description: Always use this skill before creating or updating a pull request. It governs PR titles, descriptions, branch preparation, commits intended for a PR, and watching the PR until its checks are green and its review threads are answered.
---

# File a pull request

## Before you open it

Run `pnpm verify`. It runs the same steps as CI, and the pre-push hook runs it again. Never pass `--no-verify`; a Claude Code hook blocks it. If a hook fails, fix the cause.

Branch and commit rules are in the `babysit-git` skill.

## Title

The title is a Conventional Commit subject: `<type>(<optional-scope>): <what changes and why>`, for example `fix(api): refuse a meeting link that is not Teams or Google Meet`. The type is one of `CONVENTIONAL_TYPES` in [`scripts/conventional-commit.mjs`](../../../scripts/conventional-commit.mjs), and the scope is lower-case words joined by hyphens. A squash merge puts the title on `master`, and the PR title workflow checks it against the same list.

Write the title from the final diff, the way a commit subject tells a human what changes and why.

## Description

The description follows [`.github/pull_request_template.md`](../../../.github/pull_request_template.md): its Problem, Change and Verification sections, in that order. The comment under each heading says what the section holds. Write each section to that brief from the final diff, then delete the comments.

The description has no sign-off section. Changes listed under "Needs owner sign-off" in AGENTS.md go to the user in your final chat message, as that section says.

An agent cannot upload a file to a pull request, so list the screenshot and recording paths under Verification and show every one of them in your chat reply: images embedded, before next to after for each screen, and recordings by absolute path. The owner can drag them into the description. Show synthetic data only, nothing from production. Never commit evidence.

Put screenshots in a table, one row per screen, the `before` shot on the left and the `after` shot on the right. A screen that is new has `none` in the Before cell. Recordings go below the table.

```md
| Screen  | Before                                          | After                                         |
| ------- | ----------------------------------------------- | --------------------------------------------- |
| Consent | ![consent before](https://…/consent.before.png) | ![consent after](https://…/consent.after.png) |
```

Leave `Co-Authored-By` trailers and other AI attribution footers out of the title and description.

## Watch

After you open or update a pull request, watch it until every check is green and no review thread is waiting on you. When the harness offers a pull request watch, use it and end the turn; otherwise follow the checks with `gh pr checks --watch`.

- A failing check: read its log, fix the cause on the branch and push. A failure the diff did not cause is rerun once and reported to the user.
- A review comment: fix what it asks, or answer it in its thread when you disagree or need a decision.

Update the title and description whenever a fix changes what the pull request does.
