# DSH real-app acceptance (AC-499)

Generated: 2026-12-10T12:38:56.682Z

## Real run (measured)

- isolated root: `/data/home/yale/work/claudecodeui-worktrees/dsh-provider-m3-real-app-acceptance/tmp/dsh-provider-real-app-acceptance/run-1796906290448`
- non-production port: `31417`
- per-run DSH_HOME: `/data/home/yale/work/claudecodeui-worktrees/dsh-provider-m3-real-app-acceptance/tmp/dsh-provider-real-app-acceptance/run-1796906290448/dsh-home`
- real package: `@deepseek-ai/dsh@0.2.2-rc.5` (0.2.2-rc.5)
- credential: supplied out of band via DSH_ACCEPTANCE_API_KEY; copied into the isolated DSH_HOME only
- app session: `754bd595-5141-4552-a6ff-0ad4b12b1098`; native ACP id: `79cf1de0-d40f-41fa-aa82-7568ccbce3f7`
- three-way identity: UI copy = DB `provider_session_id` = journal `session.v4.jsonl`
- allow round: permission card answered Allow once; the escalated Bash call executed
- reject round: permission card answered Deny; the rejected command did NOT execute
- resume: host closed, next turn resumed the SAME native id across processes
- refresh: composer still names DeepSeek (placeholder: `Type / for commands, @ for files, or ask DeepSeek anything...`)
- cleanup: no new dsh ACP process after shutdown (hostPids=[184375,206629])

Screenshots: `permission-allow.png`, `session-create.png`, `permission-reject.png`, `resume-refresh.png`.

## Not-evaluated inventory (never passed by this run)

- file/resource attachments: no reading for `type:"resource"` blocks ⇒ supportsFiles stays false
- token usage: the journal carries no measured usage row ⇒ supportsTokenUsage stays false
- session forking: ACP `session/load` was not registered and forking was never measured ⇒ supportsSessionForking stays false
- custom models: the ACP runtime selects only its advertised catalog ⇒ supportsCustomModels stays false
- permanent authorization (`allow_always` / session whitelist): only single allow/reject decisions are measured
- zstd journals: only `compression:none` `session.vN.jsonl` is read; compressed content is not decoded
- persisted transcript after refresh: the M3 reader/synchronizer exist as leaves but are not mounted on the registry provider, so a reloaded DSH conversation renders no historical messages
- DeepSeek-official account identity/refresh: this run uses a supplied Messages-compatible credential, not a signed-in DeepSeek account
