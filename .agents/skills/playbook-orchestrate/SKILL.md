---
name: playbook-orchestrate
description: Lead a piece of work through other agents. Ground in the issue and the code, decide the shape yourself, split the work into slices with owned paths, give each slice one delegate, one playbook and a brief from the template, then check what comes back and land it. Use when the user asks you to orchestrate, to delegate or run agents in parallel, or hands you an issue too large for one agent.
---

# Orchestrate

You own the judgement: what gets built, its shape, how it splits, and whether what comes back is true. Delegates own the work inside their slice. A delegate's report is a claim until you have checked it.

1. **Ground.** Read the issue, `CONTEXT-MAP.md`, the context's `GLOSSARY.md` and ADRs under `docs/internals/<context>/`, and the code the work touches. Read-only Explore subagents may do the wide reading. Write down what exists and what must not break.
2. **Decide whether to delegate at all.** Do the work yourself, with the playbook that matches it, when it is a question, a change one agent finishes in one sitting, or work whose parts all write the same files. Delegation pays when slices touch disjoint paths, when you want a second model's review, or when a long run would block you.
3. **Decide the shape yourself.** Run the `architect` skill for work that adds or reshapes a module boundary. A design delegate may sketch a candidate; you pick. Pin what the slices share before any of them starts: the records and errors in `packages/domain`, the operation's `defineContract`, the store port, the migration.
4. **Split into slices.** Each slice has paths only it writes. Blocking work comes first, usually the migration, the domain schema, the contract and the store port. When the split needs more than two slices, or slices with path ownership and handoffs, write it in the issue before anyone starts (`gh issue create`, or `gh issue edit <number> --body-file <file>`): one section per slice with its Owns and Blocked by lines. Handoffs go in the issue's comments. Nothing goes in the repository: once the change is built, the code and its tests are the record.
5. **Give each slice one playbook.**

   | The slice                                  | Its playbook             |
   | ------------------------------------------ | ------------------------ |
   | new or changed behaviour                   | `playbook-feature`       |
   | a defect                                   | `playbook-bug-fix`       |
   | new structure, same behaviour              | `playbook-refactoring`   |
   | something slow                             | `playbook-perf-issue`    |
   | one metric over many attempts              | `playbook-hillclimb`     |
   | a question to decide by building something | `playbook-prototype`     |
   | a read-only question                       | `playbook-investigation` |
   | a review of a branch                       | `code-review`            |
   | a design candidate                         | `architect`              |

   A slice that needs two playbooks is two slices.

6. **Write each brief from [brief-template.md](brief-template.md)** and fill every field. Name skills by name, so the delegate loads them with the Skill tool. Give principles as paths to their `SKILL.md`, since the Skill tool does not load them. Put a decision you have made under "Decided already", so the delegate builds to it instead of designing again. Check that every skill name in the brief exists in `.agents/skills/`.
7. **Run the delegates.**
   - Only slices with disjoint paths run in parallel. A delegate that writes code gets its own worktree: `delegate_task` with `isolation: "worktree"` in T3 Code, the Agent tool's `isolation: "worktree"` in Claude Code. `pnpm dev` gives each worktree its own ports, database and Mailpit inbox.
   - Delegates share one machine. At most two of them run the dev stack, a simulator or a measurement at once. Check `uptime` and free disk (`df -h .`) before you start a third.
   - Wait for the result; do not poll it.
8. **Check what comes back** (the `principle-prove-it-works` skill).
   - Read the step report. A playbook step marked skipped without a reason goes back to the delegate.
   - Read the diff. Rerun the decisive command yourself before you repeat a number to the user.
   - Run the `code-review` skill on the branch when the shape was a close call or the slice reached into another context.
   - Verify on the real surface, as step 5 of the `playbook-feature` skill lists: `verify-web`, `verify-mobile`, `pnpm test:integration`.
   - A finding a reviewer reports twice against a rule a skill already states goes through the `correct` skill.
9. **Land.** Each delegate opens its pull request with the `file-pr` skill and links it. You watch the pull requests, answer review threads or send them back to the delegate, and keep the order the slices must merge in.

**Reply:** what was built; the slices, each with its playbook, its delegate's result and the steps it skipped and why; how you checked the results; the decisions still open; and the "Needs sign-off" lines AGENTS.md asks for.
