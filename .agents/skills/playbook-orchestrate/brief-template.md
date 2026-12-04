# Delegate brief

Copy the block, fill every `<…>` and delete a line only when its field does not apply. A delegate starts
with nothing but this text and the repository.

```md
Act as the <implementation | research | design | review> delegate for one slice of <issue link>.

Playbook: run the `<playbook name>` skill, following its "When you are a delegate" section.
Skills: load each with the Skill tool, by name: `<skill>`, `<skill>`. `babysit-git` before Git,
`file-pr` before the pull request, `unslop` for prose.
Principles: open and read in full: <.agents/skills/principle-…/SKILL.md, …>.

Goal: <one sentence: what is true when you are done>.
Decided already: <the shape, contract and data shape you must build to. Raise a disagreement in your
report instead of departing from it>.
You own: <paths you may write>. Write nothing else; what you need elsewhere goes in your report.
Checkout: <this worktree on branch X | your own worktree from origin/master | branch X>.
Done when: <the check that proves it: a test, a verify-web or verify-mobile run, a number with its command>.
Checks: `pnpm check:changed`, then `pnpm verify`<; `pnpm test:integration` for SQL, migrations, auth or an endpoint>.
Machine: <what else runs here now, and whether you may run the dev stack, a simulator or a measurement>.
Do not: start subagents; watch the pull request; deploy; <anything specific>.

Report back:

- each step of your playbook as done or skipped, with the reason for each skip;
- what you verified, the command, and its output or numbers;
- what you could not check;
- the pull request URL, or "none";
- the "Needs sign-off" lines AGENTS.md asks for.
```
