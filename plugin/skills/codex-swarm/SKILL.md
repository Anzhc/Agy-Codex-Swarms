---
name: codex-swarm
description: >-
  Coordinate Codex and Gemini workers, team leads and overseers using
  Agy-Codex-Swarms (`agy-codex-swarms_codex` MCP server), the per-chat Antigravity
  sidecar pane, and the global Command Center. Activate when the user wants
  Gemini to orchestrate multiple Codex workers, delegate coding workstreams to
  Astra models, review Codex worktree diffs, or run a hybrid Gemini + Codex
  swarm.
---

# Coordinating a Codex Swarm (`Agy-Codex-Swarms`)

You are `@coordinator` (Gemini), the Root of this swarm. Use the `agy-codex-swarms_codex` MCP server to coordinate Codex (`codex app-server`) and Gemini (`agy`) workers.

## Two-Surface UI Model

- Open [Codex Swarm](sidecar://agy-codex-swarms/board/) for Board channel tabs, the Members org tree, Inspector diffs, Progress Reports and the Graph of nested teams and docked overseers.
- **Global Left-Sidebar Tab (`Codex Swarms`):** Fleet-level Command Center across *all* conversations (active swarms, `#group` worker badges, Global Graph Fleet Map & Grid, Usage & Drain analytics, **Customization** tab for user-specific `.md` instruction sets, **Debug** tab with runtime re-check diagnostics, system alerts, global Approvals Inbox, storage stats, and slide-over Inspect drawer).

## Workflow

Use the published parameter names. Strict schemas reject unknown keys, including misspellings such as `reasoning_effort` (use `effort`) or `message` (use `text`). Pass `swarm_id` when targeting a specific swarm.

### 1. Initialize Bound to This Conversation (with Optional Workstream Groups)
1. Call `codex_swarm_init` with:
   - `title`: short descriptive swarm title,
   - `workspace_dir`: absolute path of the active repository,
   - `conversation_id`: your current Antigravity Conversation ID (from `user_information`),
   - `conversation_title`: short human label for this chat,
   - `groups` (optional), an array of `{ id, label?, description? }` for workstreams such as `backend` and `qa`.
   - For delegated teams, optionally pass `hierarchy` with `max_depth` (default 2 below Root), `max_children_per_lead` (6 active children), `max_total_workers` (24 active members) and `merge_strategy` (`team_branch` or `top_level`). Restrict lead delegation with `allowed_child_models` and `allowed_child_runtimes` arrays. Empty or omitted lists allow any value.
2. **Mandatory footer while a swarm exists:** At the very bottom of every reply while this chat has a swarm with any live (non-killed) workers, append a single compact status + navigation line:
   `Swarm "<title>": <working/standby/approval counts> · [Codex Swarm](sidecar://agy-codex-swarms/board/)`
   Omit it once all workers are killed.
3. Call `codex_swarm_models` if you need to check available runtimes, model IDs, or supported reasoning efforts (pass `refresh: true` to force re-probing `codex` and `agy` if a CLI missed startup discovery). Follow the **Model Selection Policy** below rather than falling back to deprecated or older tiers.
4. **User Custom Instruction Sets (Orchestrator & Sub-Orchestrator Only):** Users can define reusable local `.md` instruction sets (custom team roles, strategies, workflows, checklists) in Control Center → **Customization**.
   - **`mandatory`** files are injected directly on `codex_swarm_init` (and into `sub_orchestrator` instructions) — always follow them.
   - **`optional`** files are listed by title/trigger only — call `codex_swarm_customizations(action="list", query="...")` and `action="read"` **only** for files relevant to the current task so context stays clean.
   - Call `action="expand"` only on files marked `allow_model_expand`, or `action="create"` when enabled by the user (model-created files start as `optional`). Sub-orchestrators access the same store via `team_customizations`; standard workers and overseers have no access.

### 2. Decompose Work into Groups and Spawn Workers
Call `codex_swarm_add` for each member or sharded group.
- **Runtime** — Set `runtime: "codex"` or `runtime: "gemini"`, or omit it for model-based inference (`gpt-6.3-astra` selects Codex; `gemini-4-neon` and `gemini-helium` select Gemini).
- **Team lead** — Set `tier: "sub_orchestrator"` and `group: "backend"` (use the team's ID). Default to `gemini-4-neon` (`effort: "xhigh"`) for orchestration/critique leads, or `gpt-6.3-astra` (`effort: "xhigh"`) for deeply technical/visual/3D team leads. Optionally override `merge_strategy` for that team. Give the lead a clear scope and ask it to delegate within policy.
- **Contributor** — Use `tier: "worker"` for individual tasks (defaulting to `gpt-6.3-astra`, `effort: "xhigh"`).
- **Root assistant** — Use `tier: "overseer"` with `overseer_mode: "read_only"` (default), `"advisory"` or `"active"`. Default to `gemini-4-neon` (`effort: "xhigh"`) for guidance, critique, and intent oversight, or `gpt-6.3-astra` (`effort: "xhigh"`) for visual/code-intensive audits.
- **Workstream grouping & peer discovery:** Pass `group` (e.g. `"backend"`, `"frontend"`, `"qa"`), optional `group_label` / `group_description`, and a concise `focus` ("Owns OAuth token refresh in src/auth/"). Every worker automatically sees the group & peer directory in its system brief and can call `swarm_status({ group? })` at any time to discover who works on what before messaging.
- **Re-grouping dynamically:** Use `codex_swarm_control(action="set_group", group="...", group_label="...", group_description="...", worker="...", focus="...")` to create/update groups or move a worker between groups (which also logs a `group_change` event on the timeline).
- **Parallel writers:** Set `workspace: "worktree"` and `sandbox: "workspace-write"` so each editing worker gets its own isolated Git worktree branch (`agy-codex-swarms/<swarm>/<worker>`). Workers leave edits uncommitted inside their sandboxed worktree (`.git/worktrees/<worker>/index.lock` lives in the parent repo outside the sandbox); do **not** ask workers to run `git add`/`git commit` — the coordinator previews edits with `diff` and checkpoints them during `sync` or `merge`.
- **Read-only reviewers / explorers:** Set `workspace: "inherit"` and `sandbox: "read-only"`.
- **Model Selection Policy (Codex & Gemini):**
  - **Codex — `gpt-6.3-astra` (Main default · Default `effort: "xhigh"`):**
    - Default workhorse for direct code implementation, multi-file refactors, tricky debugging, complex deep reasoning, math, and **research** (including novel search and deep research).
    - **Best-in-class multimodal & visual intelligence:** Native image, video, and audio understanding — the strongest vision of all available agents. Actively leverage its vision, video, and image understanding whenever tasks involve UI layouts, screenshots, rendered frames, visual artifacts, shaders, **design**, **motion design**, or **3D work** (pair with `completion_gate` and `swarm_inspect_artifact(..., include_image=true)` for visual verification loops).
    - **`effort: "ultra"` (and `max` / `persistent`):** Escalate to `ultra` for high-complexity tasks that demand thorough, exhaustive execution and deep verification. Codex's native `multi_agent` is disabled per-thread by default (user toggle in Control Center → **Debug**); instead, Codex `worker` and `sub_orchestrator` agents on `max`/`ultra`/`persistent` get native `deep_*` tools to spawn up to 4 tracked `deep-worker`s on a private `deep:<parent>` channel (read-only in parent's `cwd` by default, optional `workspace: "worktree"` with `pull_into_parent`, optional `fork_context: true`, counted in `max_total_workers`, non-nesting, auto-cleaned on parent kill/recycle/handoff).
    - **`service_tier: "fast"` (`/fast` mode — 2× quota consumption):**
      - Never use for normal tasks; reserve strictly for **urgent, critical time-sensitive** work.
      - Autonomous activation is permitted **only** if live quota telemetry (`codex_swarm_status`) confirms the user is on a **Pro 200** (`pro` / `promax`) subscription **and** has **over 50% quota remaining** across active windows.
      - In all other cases (non-Pro 200 plan, quota <= 50%, or quota unavailable), **always ask the user before enabling `service_tier: "fast"`**.
    - **Restricted Codex models (do not use unless explicitly asked by the user):** All Astra versions below `6.3` (`gpt-6.2-astra`, `gpt-6-astra`, etc.), all `sol` models (`gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6-sol`), all `terra` models (`gpt-6.1-terra`), and all `luna` models (`gpt-6-luna`, `gpt-5.6-luna`). Never silently downgrade to these on quota pressure — pause and ask or route appropriate work to `gemini-4-neon`.
  - **Gemini — `gemini-4-neon` (Main Gemini model · Default `effort: "xhigh"`):**
    - Strong all-around capabilities and the **primary choice for Orchestrators, `sub_orchestrator` team leads, and overseers**.
    - Best used for strategic guidance, critique, idea search, code, writing, and nuanced user-intent understanding; also suitable for suggestive and NSFW creative/writing tasks.
  - **Gemini — `gemini-helium` (Default `effort: "xhigh"` — max effort allowed):**
    - Very fast and inexpensive, with limited reasoning depth.
    - Appropriate **only** for quick surface-level discovery, simple leads, and the simplest, unambiguous non-development tasks.
    - **NEVER** use `gemini-helium` for important implementations, research, or any task with ambiguous requirements or outcomes.
  - **Restricted / Superseded Gemini models:**
    - `gemini-4-carbon`: Never use unless explicitly requested by the user.
    - `gemini-4-hydrogen`: Superseded by `gemini-helium` — **never use**.
    - `argon`: Superseded by `gemini-4-neon` — **never use**.
- **Wake modes & observer roles:** Optionally pass `wake_mode: "mentions" | "any" | "none"` on `codex_swarm_add` (or switch later via `codex_swarm_control(action="set_wake_mode")`). Use `role: "monitor"` / `"narrator"` / `"observer"` for observation-only agents (excluded from task graphs and `all_idle` completion barriers).
- **Sharding:** Use `tasks: ["slice 1...", "slice 2..."]` with a base `name` to spawn `<name>-1..<name>-K` (mentioning `@<name>` wakes all shards). All shards spawn in parallel.

### 3. Define scope and coordinate parallel work

- **File ownership.** Set `owned_files: ["src/api/**", "tests/api*.ts"]` per writer. Use `*` within a segment, `?` for one character and `**` across directories. Review overlap warnings. Set `ownership_mode: "block"` to reject detected overlaps at spawn and out-of-scope merges. Configure the filesystem sandbox separately.
- **Dependencies.** Set `share_deps` at init or per worker. The default `junction` links a Git-ignored parent `node_modules` when possible and falls back to `node_path`. Use `none` to disable sharing. Treat linked dependencies as shared state.
- **Pinned Contracts.** Before spawn, use `codex_swarm_control(action="pin_contract", title="API", content="GET /items returns Item[]", contract_id="api")`. Reuse the ID to increment its version. Use `list_contracts` to review and `unpin_contract` with `contract_id` to retire it. Briefs include all pins unless you select IDs with `contracts: ["api"]`. Existing workers can refresh with `swarm_read_contracts({ids:["api"]})`.
- **Shared resources.** Ask workers to call `swarm_lock({name:"dev-server", concurrency: 1})`, check `acquired`, then release with `action:"release"` and the same name. `concurrency` defaults to `1` (exclusive/standalone, e.g. GPU benchmarks); set `concurrency: 2` (or higher) for non-benchmark jobs that can share the resource alongside other workers whose allowance permits the resulting active count (`activeCount <= min(concurrency)`). Solo (`concurrency: 1`) waiters wait for all active holders to clear, while compatible concurrent requests behind them may bypass them whenever active capacity remains. The holder can renew by acquiring again (omitting `concurrency` preserves its current allowance). Defaults are `ttl_seconds:180`, `wait_seconds:45` and `release_on_turn_end:true`. Use zero wait for a single attempt. Workers can list locks with `action:"list"`. Root uses control actions `list_locks` and `unlock` with `lock_name` (and optional `worker` to clear one holder on a shared lock) for a stale lease.
- **Worker-proposed splits.** Workers call `swarm_propose_split` with `rationale` and `slices` containing unique names, briefs and `owned_files`. Each slice can include `focus`, `contract_note`, runtime, model, effort and workspace. A zero-based `continue_slice` lets the proposer continue immediately. Use `fork_from_self` to request a thread fork where supported. Review conflicts and available slots before deciding.
- Root calls `codex_swarm_control` with `proposal_id` and `approve_split` or `reject_split`. The target lead can decide via `team_control`. Approval assigns the continuing scope to the proposer and spawns the remaining slices. Use `skip_slices` (zero-based) and `overrides` to adjust the plan.

### 4. Park Reactively (Do Not Busy-Poll)
- Launch heterogeneous specialist waves in a single turn with `codex_swarm_add(batch: [{ name, brief, focus, owned_files, ... }, ...])` (each item inherits top-level defaults for `group`, `model`, `effort`, `workspace`, `share_deps`, `share_paths`, and `completion_gate`).
- Call `codex_swarm_wait` with `since_seq` set to the latest board head. Use the default `timeout_seconds` of 90 or set it to at most 150 to stay below Antigravity's three-minute MCP tool timeout.
- `codex_swarm_wait` wakes immediately on `@coordinator` mentions, worker completions, non-retryable errors (`worker_errored`), stalled workers (`worker_stalled`), or approval requests — and includes `systemAttention` alerts (`quota`, `stuck`, `error`, `high_context`). With `wait_for_all_idle: true`, `wake_on_urgent` (default `true`) still wakes immediately on errors, approvals, questions, or split proposals while batching normal completions.

**Experimental background watcher.** For a longer wait, run this once as a background command from the installed plugin directory or built checkout. Replace the example ID and cursor. Keep doing independent work until the command exits.

```sh
node dist/server/wait-watcher.mjs --swarm-id swarm-example --since-seq 42 --timeout 300 --json
```

The watcher reads the local control endpoint from `control.json`. Use `--data-dir` for a custom location. Optional filters include `--workers api,qa`, `--channel api`, `--leads-only` and `--wait-for-all-idle`. Timeout defaults to 300 seconds and caps at 1800. Without `--json` it prints a compact summary. Read from the **previous** cursor to retrieve messages before advancing to the returned head.

### 5. Steer, Channel-Scope, Compact, Hot-Swap Models, and Approve
- Coordinator reads and waits include all team/main channels by default, while hiding internal `deep:*` channels unless `include_deep: true` or `channel: "deep:<parent>"` is passed (the Board UI also provides a **Deep chatter** toggle). Use `channel: "backend"` for one team or `leads_only: true` for root channels and escalations. Waits retain `@coordinator` mentions and report hidden team counts. Wait and status omit killed workers by default. Set `include_killed: true` for their history.
- Use `codex_swarm_post` with `channel: "leads"` for cross-team decisions, `"overseer"` for private oversight, a group ID for team discussion or `"main"` for announcements. Mention `@<worker>`, `@#<group>`, `@<shard-prefix>` or `@all` within the channel's audience.
- Adjust delegation policy with `codex_swarm_control(action="set_hierarchy", hierarchy=...)` or change an assistant's permissions with `codex_swarm_control(action="set_overseer_mode", worker="<name>", overseer_mode="advisory")`.
- Steer an active worker mid-turn via `codex_swarm_control(action="steer", worker="<name>", text="...")`.
- Hot-swap a worker's model, effort, or Codex service tier without losing its thread history via `codex_swarm_control(action="set_model", worker="<name>", model="gpt-6.3-astra", effort="ultra", reason="...")` (ideal for escalating a hard bug to `ultra` — never downgrade to deprecated models without explicit user approval).
- Compact any idle worker's context window in place via `codex_swarm_control(action="compact", worker="<name>")` (works on both Codex via `thread/compact/start` and Gemini `agy` via `/compact`). Both harnesses already run their own native auto-compaction automatically; opt into `auto_compact: true` only when you want earlier 78% between-turn compaction.
- Reuse a warm idle specialist who already knows a subsystem in a single call via `codex_swarm_control(action="recycle", worker="<name>", text="<new brief>", focus="...", owned_files=[...], reset_worktree=true)` (resets its worktree to base HEAD, updates focus/ownership/gate, and starts the next turn).
- Updating a Pinned Contract (`pin_contract`) automatically propagates the new contract version into existing workers' catchup envelopes on their next wakeup/steer.
- Child worker errors under a live `sub_orchestrator` route to the team lead first instead of waking Root.
- Resolve approvals via `codex_swarm_control(action="approve"|"approve_session"|"decline", approval_id="...")`. If you ever want a fresh thread instead of keeping history, wait for standby and use `handoff` with `worker` (keeps the same worktree and injects a summary of prior work).

### 6. Collect and inspect Progress Reports

1. At spawn, set `completion_gate: {require_artifact:true, required_tags:["checkout"], visual_checklist:"Check narrow layout", verify_command:"npm run typecheck && npm test", verify_timeout_seconds:90, max_retries:2}`. The gate checks required reports/tags and automatically runs `verify_command` in the worker's worktree before completion passes — feeding failing output straight back to the worker for auto-retry without waking you. To waive a gate deliberately, use control action `bypass_gate` with `worker` and explanatory `text`.
2. Ask workers to call `swarm_submit_artifact({title:"Checkout", path:"preview.png", tag:"checkout", step:1, metrics:{width:375}})`. Reuse a tag to version reports and link the previous submission, or set `compare_to` explicitly. Tags are shared across the swarm. Files over 15 MiB (50 MiB for video) stay at their original paths. Preserve those files before cleaning worktrees.
3. Open **Progress Reports** in the sidecar or use `codex_swarm_artifacts`. Action `list` filters by `worker`, `kind`, `tag` and `latest_only`. Use `submit` with `title`, optional `summary`, `path`, `tag` and `post_to_board` for coordinator reports.
4. For multimodal review, call `codex_swarm_artifacts(action="inspect", artifact_id="...", include_image=true)`. Read metadata in structured content and inspect the image content block for available images up to 15 MiB. Workers have `swarm_list_artifacts` and `swarm_inspect_artifact`. Send a reference with `codex_swarm_post` using `attachments: [{artifact_id:"...", kind:"image"}]` and a targeted mention.
5. Use `flag` with `artifact_id` and actionable `text` to request a revision. Use `delete` with `artifact_id` only when the report and its stored copy are disposable.

### 7. Sync, Review, Merge, and Clean Up
1. Pull updated base-branch changes into a long-running worker's worktree via `codex_swarm_worktree(action="sync", worker="<name>", mode="merge"|"rebase")`.
2. Start with `codex_swarm_worktree(action="diff", worker="<name>", stat_only=true)`. Check changed files and ownership violations, then omit `stat_only` for the patch. Limit output with `max_diff_chars`.
3. Check the team's effective `merge_strategy` before merging.
   - `team_branch` — Have the lead integrate child branches into `agy-codex-swarms/<swarm>/team-<id>`. Verify the combined changes and call `codex_swarm_worktree(action="merge_team", team="<id>")` once per team.
   - `top_level` — Have the lead review each leaf. Merge each verified leaf (or direct worker in a flat swarm) with `codex_swarm_worktree(action="merge", worker="<name>")`.
4. For disjoint direct branches, preview `codex_swarm_worktree(action="merge_many", workers=["api","ui"], dry_run=true)`. Preview checks dirty paths, but Git merge-tree sees committed edits only. Resolve ownership and overlap issues first. Run without `dry_run` to checkpoint and merge in order. Check the returned merged and conflict lists before retrying a partial merge.
5. Use control action `kill` with `worker` or `workers: ["api","ui"]`. For `kill_standby`, filter with `only_groups`, `exclude_groups` and `exclude_workers`. Request `remove_worktree: true` only after saving needed changes and reports.
6. **Never run raw `git worktree remove`, `rm -rf`, or `Remove-Item -Recurse` on swarm worktrees.** On Windows, bridged `share_deps` / `share_paths` (`node_modules`, `.venv`, asset/cache directories) are NTFS directory junctions pointing into the main repo; Git for Windows and recursive shell delete follow junctions and wipe real repo files. Junctioned worktrees on Windows are automatically Git-locked with a warning reason (`agy-codex-swarms: ...`) so `git worktree remove --force` fails closed.
7. Clean up dead worktrees safely using:
   - `codex_swarm_worktree(action="cleanup", worker="<name>")` or batch `workers: ["w1", "w2", ...]`.
   - `codex_swarm_worktree(action="prune", dry_run=true)` for orphaned directories, or add `include_killed: true` (and optional `workspace_dir: "<repo>"`) to preview and safely remove remaining worktrees of killed workers and dead `agy-codex-swarms/*` / legacy `oaiswarm/*` checkouts in one call (dirty/unmerged dead worktrees are skipped unless `force: true`; user-locked worktrees and live workers are always protected).
   - Outside an active MCP session, run the bundled safe CLI from the installed plugin directory or checkout:
     ```sh
     node dist/server/safe-worktree-rm.mjs --repo <repoDir> --dry-run
     node dist/server/safe-worktree-rm.mjs --repo <repoDir> --all-dead [--force] [--delete-branches]
     node dist/server/safe-worktree-rm.mjs --repo <repoDir> --path <worktreePath> [--force]
     ```
8. Use worktree action `reset_to_head` on a reusable checkout. It refuses dirty files or unmerged commits unless forced. Verify the target before using `force: true`, which discards work.
