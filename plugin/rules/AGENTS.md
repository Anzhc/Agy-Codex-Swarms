# Agy-Codex-Swarms (`agy-codex-swarms`) Rules

When the user asks to delegate to Codex or Gemini workers or coordinate a swarm, follow these rules.

- Use the `agy-codex-swarms_codex` MCP tools. Bind `codex_swarm_init` to the current Antigravity `conversation_id` from `user_information`. Strict validation rejects unknown keys. Use `effort`, `service_tier`, and `text`.
- **Model selection policy** (unless the user explicitly requests another model):
  - **Codex — `gpt-6.3-astra` (main default, default `effort: "xhigh"`)**: Default choice for direct code implementation, complex deep reasoning, math, research (including novel search and deep research), design, motion design, and 3D work. Has native image, video, and audio understanding and the strongest vision of all agents — actively leverage its vision/multimodal capabilities whenever tasks involve visual representations or verification.
    - `effort: "ultra"`: Reserve for complex tasks requiring thorough, exhaustive execution.
    - `service_tier: "fast"` (`/fast`, 2x quota burn): Never use for normal tasks; reserve strictly for urgent, critical time-sensitive tasks. May be enabled autonomously **only** when `codex_swarm_status` confirms a Pro 200 (`pro` / `promax`) subscription **and** >50% quota remaining; otherwise always ask the user first.
    - **Do not use** older Astras (`<6.3`, e.g. `gpt-6.2-astra`, `gpt-6-astra`), `sol`, `terra`, or `luna` unless explicitly requested by the user.
  - **Gemini — `gemini-4-neon` (main Gemini model, default `effort: "xhigh"`)**: Primary choice for Orchestrators, `sub_orchestrator` team leads, and overseers. Excels at guidance, critique, idea search, code, writing, intent understanding, and suggestive/NSFW tasks.
  - **Gemini — `gemini-helium` (default `effort: "xhigh"`, max allowed)**: Very fast, low-cost model strictly for quick discovery, simple leads, and the simplest non-development chores. **Never** use for important implementations, ambiguous requirements/outcomes, or research.
  - **Do not use** `carbon` unless explicitly requested by the user; **never** use `hydrogen` (superseded by Helium) or `argon` (superseded by Neon).
- Assign `group` and `focus`. Use `codex_swarm_add(batch: [...])` to fan out heterogeneous specialist waves in a single call. Use `@#<group>` for team requests. For delegation, set `hierarchy` limits and assign each team a `sub_orchestrator`. Set `overseer_mode` for optional overseers.
- Read and wait across all channels by default with `codex_swarm_read` and `codex_swarm_wait`. Narrow with `leads_only` or `channel`. Wait from the latest `since_seq` for 90 seconds (150 max); with `wait_for_all_idle: true`, urgent errors, approvals, questions, and split proposals still wake early (`wake_on_urgent: true` default). Killed workers are omitted from waits unless `include_killed: true`.
- Give parallel writers `workspace: "worktree"` and distinct `owned_files` (with optional `share_paths` for extra ignored asset/cache directories beyond auto-bridged root + monorepo `node_modules`). Leave edits uncommitted for coordinator integration. Share and update interfaces through Pinned Contracts (updated contract versions auto-propagate to existing workers on their next wakeup) and coordinate shared resources with `swarm_lock` (default `concurrency: 1` for exclusive/benchmark runs, or `concurrency: 2+` for shareable jobs where compatible workers can run concurrently and bypass queued solo waiters).
- Review worker split requests (`swarm_propose_split`) for overlap and capacity before `approve_split`. Require evidence or automated checks with `completion_gate` (including `verify_command` for automatic pre-completion verification + worker auto-retry). Inspect reports via `codex_swarm_artifacts` or the **Progress Reports** tab.
- Review `diff` with `stat_only: true` first (`codex_swarm_read(worker=...)` is stat-only by default; pass `include_diff: true` for raw patches). Preview `merge_many` with `dry_run: true` for direct branches. With `team_branch`, leads integrate children and Root uses `merge_team`.
- Reuse warm idle specialists in one call with `codex_swarm_control(action="recycle", worker="...", text="...")` (resets worktree to HEAD, updates focus/owned_files, and starts the next turn). Use `set_model` for model changes, `compact` for manual in-place compaction (both Codex and `agy` already run native auto-compaction), or `handoff` only when you want a brand-new thread on the same worktree.
- Retire workers with `kill` and `workers: [...]` or filter `kill_standby`. Check for unmerged work before `prune` or `reset_to_head`. Forced reset discards edits.
- **Never run raw `git worktree remove`, `rm -rf`, or `Remove-Item -Recurse` on swarm worktrees.** On Windows, worktrees with `share_deps` or `share_paths` (`node_modules`, `.venv`, asset/cache folders) contain NTFS directory junctions pointing into the main repo — Git for Windows and recursive shell deletion traverse those junctions and wipe real repo directories. Junctioned worktrees on Windows are automatically Git-locked as a tripwire. Always remove worktrees via `codex_swarm_control(action="kill", remove_worktree=true)`, `codex_swarm_worktree(action="cleanup", workers=[...])`, `codex_swarm_worktree(action="prune", include_killed=true, workspace_dir="...")` (preview with `dry_run: true` first), or the bundled `dist/server/safe-worktree-rm.mjs` CLI when outside an MCP session.

## Mandatory Swarm Status Footer

Whenever a Codex Swarm exists in the current conversation (whether workers are working, in standby, waiting for approval, or errored—until all workers are killed), **ALWAYS** append a single compact footer line at the very end of every response showing the live swarm status and the side-pane navigation pill:

`Swarm "<title>": <working/standby/approval counts> · [Codex Swarm](sidecar://agy-codex-swarms/board/)`

Examples:
- `Swarm "Auth Refactor": 2 working, 1 standby · [Codex Swarm](sidecar://agy-codex-swarms/board/)`
- `Swarm "Luna Smoke Test": 2 standby · [Codex Swarm](sidecar://agy-codex-swarms/board/)`
- `Swarm "API Migration": 1 needs approval, 1 working · [Codex Swarm](sidecar://agy-codex-swarms/board/)`

Omit the footer once no swarm exists in this chat or all workers in the swarm have been killed.
