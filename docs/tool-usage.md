# How Night Shift uses Tirion, Omega and SonarQube Cloud

A running record of how the project uses the three required tools, for the
submission write-up. Each section maps to a scorecard line. Keep it honest:
anything planned but not done goes under "Not done yet".

## Scorecard map

| Points | Criterion | Where it is covered here |
|---:|---|---|
| 25 | Tirion and SonarQube | [Tirion](#tirion), [SonarQube Cloud](#sonarqube-cloud) |
| 25 | Omega | [Omega](#omega) |
| 20 | Tools working together | [Working together](#working-together) |
| 20 | Would a real team leave it running? | [Trust](#trust) |
| 10 | Demo video | [Evidence to show](#evidence-to-show) |

## Tirion

### Building the project with Tirion

Tirion is the main coding tool. The crew (`app/src/`) and the sample app
(`sample-app/`) were built in Tirion sessions.

| Date | Tirion session | Model | Mode | What it built |
|---|---|---|---|---|
| 2026-12-20 | `sess_089283fea62ebb95` | claude-opus-5-5 (Claude plan) | build | Commit `27ed95d`: fixed the 2 SonarQube issues found through the SonarQube MCP Server (see [SonarQube issues found and fixed](#sonarqube-issues-found-and-fixed)). 156 events, about $0.71 (Tirion's estimate). |
| 2026-12-20 | `sess_c4a6122a486315c8` | claude-opus-5-5 (Claude plan, through Tirion's `claude-plan` provider) | build | Commits `d927794` (crew: scout, upgrader, Tirion worker, verifier, reporter, Omega durable pipeline, SonarQube client, tests, sample app) and `5ae08ba` (log why Tirion failed, short test-failure summaries). 984 events, 120 model calls, about $6.08 (Tirion's estimate). Ran `tsc --noEmit` and `npm test` itself to check its work. |

Screenshots of these sessions are in the submission notes (Tirion v0.5.0,
the `nightshift` workspace, the end-of-turn summary).

To list sessions again: `tirion sessions list`, then
`tirion sessions show <id>`. For the submission, an HTML export is possible
with `tirion sessions export <id> --html`.

### Tirion inside the running crew

Tirion is not only the build tool. The crew calls it, headless, in two places:

1. **Fixer** (`app/src/tirion.ts`): when an upgrade breaks `npm test`, the
   upgrader hands the fix to `tirion --prompt` in build mode. The prompt
   forbids rolling the package back, deleting or skipping tests and weakening
   assertions. When the SonarQube gate fails on a pull request, the SonarQube
   issues (file, line, rule, message) go back to Tirion the same way. The crew
   never edits source code itself; it only bumps versions and runs checks.
2. **The agents' model** (`app/src/tirion-model.ts`, added 2026-12-20): with
   `NIGHTSHIFT_MODEL=tirion`, the Omega agents get their text from headless
   Tirion, in ask mode with every tool denied, in an empty temp folder. This
   means the whole run uses the Tirion setup (here, a Claude plan) and needs
   no separate model API key.

## Omega

Package: `@future-agi/omega-core` 1.5.0, running locally (no Omega Cloud).
The project was started with `omega init`, which made the `app/` scaffold.

### Agents and roles (`app/src/crew.ts`)

Four Omega agents, each an `AgentSpec` run by `OmegaRuntime`:

| Agent | Job | Hands work to |
|---|---|---|
| Scout | Finds outdated packages (`npm outdated`), orders them safest first, writes risk notes | Upgrader |
| Upgrader | Makes a branch, bumps the package, runs tests, writes the PR description | Tirion (when tests break), then Verifier |
| Verifier | Checks tests and the SonarQube gate, writes the verdict, sends SonarQube issues back to Tirion | Reporter |
| Reporter | Writes the morning report from the event log | — |

Decisions that must be trusted (what to upgrade, did tests pass, did the gate
pass, merge or not) are made in code. The agents write the judgement and the
text around those decisions.

### Crash-safe steps (the pull-the-plug test)

`app/src/pipeline.ts` runs every unit of work as an Omega durable task
(`runOmegaDurableTaskEpoch`, `planOmegaDurableTaskRecovery`), with the journal
saved by `FileOmegaDurableTaskJournalStore` to `runs/<run>/journal.jsonl`.

- Scout round: 3 steps (`sync`, `scan`, `plan`).
- Each package upgrade: 6 steps (`prepare`, `bump`, `test`, `tirion-fix`,
  `open-pr`, `verify-gate`).

After a crash, `npm run night` picks the same run back up, logs where it
resumes (for example "resuming at step 3 of 6"), and does not redo finished
steps. Test: `after the plug is pulled mid-step, the restart resumes without
redoing finished steps` in `app/test/pipeline.test.ts`.

### Model providers

- `echo` (Omega's `EchoModelProvider`) for runs with no model.
- `tirion`: our own Omega `ModelProvider` that answers through headless Tirion.
- Any Omega `vendor:model` spec through `createProviderFromModel`, for example
  `nebius:<model id>` with `NEBIUS_API_KEY` as a backup.

### Long unattended run

`npm run night` runs a 6.5-hour shift by default: a new round every 30
minutes, and a heartbeat in the log every 15 minutes. The log goes to
`runs/<run>/night.log` (timestamped text) and `runs/<run>/events.jsonl`.

## SonarQube Cloud

### The project

| | |
|---|---|
| Region | EU (sonarcloud.io) |
| Organization | `sarcastic-soul` (Free plan; the repo is public) |
| Project | `Sarcastic-Soul_nightshift`, connected 2026-12-20 through the SonarQube Cloud GitHub app (this repo only) |
| Analysis | Automatic Analysis: every push to `main` and every pull request |
| Quality gate | "Sonar way" (the default), not changed |
| First analysis (2026-12-20) | 3,368 lines of code, 0 bugs, 0 vulnerabilities, 0 security hotspots, 2 code smells, 3.8% duplication. Gate not computed yet (normal for a first analysis; it is computed from the next push) |

### SonarQube inside Tirion (SonarQube MCP Server)

Tirion's built-in SonarQube checks (Vortex) need a paid add-on on top of a
Team or Enterprise plan, so they are not available on the Free plan
(`tirion vortex setup` answers "Vortex is not enabled for the organization").
Instead, Tirion reads SonarQube through Sonar's own **SonarQube MCP Server**,
run locally in Docker:

- `tirion-settings.toml` (checked in): the `sonarqube` MCP server for this
  workspace. Tirion only starts it after `/trust` in a Tirion session.
- `scripts/sonarqube-mcp.sh`: starts `sonarsource/sonarqube-mcp` read-only
  (`SONARQUBE_READ_ONLY=true`) for organization `sarcastic-soul` and project
  `Sarcastic-Soul_nightshift`. The token comes from Tirion's protected store
  (`tirion mcp secret set sonarqube --env SONARQUBE_TOKEN --local`) or from
  `app/.env`; it is never in a checked-in file.
- Checked 2026-12-20: server 1.34.0.5518, 18 tools (including
  `search_sonar_issues_in_projects`, `get_project_quality_gate_status`,
  `show_rule`, `analyze_code_snippet`), and it returned the 2 open issues below.

With this, Tirion can look up open issues, read the rule behind each one,
check a fix with `analyze_code_snippet`, and read the gate, all inside the
coding session.

### SonarQube issues found and fixed

| Found | Issue | Rule | How it was found | Fixed in | Gate before → after |
|---|---|---|---|---|---|
| 2026-12-20 | `app/src/crew.ts:44`: object literal used as a default parameter (minor) | `typescript:S7737` | First SonarQube Cloud analysis; listed by Tirion through the SonarQube MCP Server | `27ed95d` by Tirion: moved the default into a constant, `DEFAULT_TIRION_MODEL` | not computed → **Passed** |
| 2026-12-20 | `app/src/report.ts:89`: regular expression can backtrack (super-linear runtime) (major) | `typescript:S8786` | First SonarQube Cloud analysis; listed by Tirion through the SonarQube MCP Server | `27ed95d` by Tirion: `/\s*\n\s*/g` → `/\s+/g` with a callback that only turns runs containing a newline into one space (same output, linear time) | not computed → **Passed** |

How the fix went (Tirion session `sess_089283fea62ebb95`, 2026-12-20, recorded
on screen): after `/trust trust` approved the `sonarqube` server, Tirion called
`search_sonar_issues_in_projects` (2 issues), read both rules with `show_rule`,
made the two edits, checked each fixed file with `analyze_code_snippet`
(0 issues), ran `npx tsc --noEmit` and `npm test` in `app/` (17 of 17 passed),
committed and pushed. About 2 min 22 s, 15 tool calls. The first `git push`
failed inside Tirion's sandbox (SSH config permissions); Tirion re-ran only the
push outside the sandbox after approval. SonarQube Cloud then analyzed the
push: quality gate **Passed** (all 5 "Sonar way" new-code conditions OK),
0 open issues.

Add a row for every issue fixed, including ones the crew sends to Tirion
during a night run.

### What the crew does with SonarQube

What the code does (`app/src/sonar.ts`, `app/src/pipeline.ts`):

- After a pull request is opened, the verifier waits for SonarQube's analysis
  of it and reads the quality gate result and the issues.
- If the gate fails, the issues go to Tirion to fix, and the gate is checked
  again.
- A pull request merges only when the gate says OK, and only when
  `NIGHTSHIFT_AUTO_MERGE=1`. With no `SONAR_TOKEN`, the crew never claims the
  gate passed.

## Working together

| Level | Requirement | Status |
|---|---|---|
| Good | Built with Tirion, runs on Omega | Done |
| Better | Omega agents read SonarQube results and act on them | Built (verifier reads the gate and issues, sends them to Tirion). SonarQube Cloud is connected, the token is set, and the gate on `main` passes; not yet run against a real pull request |
| Best | Every code change goes through Tirion; nothing merges until SonarQube passes | Built in code; needs a real run with SonarQube connected to show it |

## Trust

Why a team could leave it running:

- Fixes must pass the project's own tests. Tirion is told not to roll back,
  skip or weaken tests.
- Nothing merges without a passing SonarQube gate, and auto-merge is off by
  default. With `NIGHTSHIFT_PUBLISH=0`, nothing leaves the machine.
- The morning report is written from the event log only, and lists crashes,
  restarts, failures and skipped packages.

## Trial runs

| Date | Run | Model | Result |
|---|---|---|---|
| 2026-12-20 | `trial-1` (0.02 h, started from inside a Tirion session) | echo | `ms` 2.1.2 → 2.1.3 passed and was committed locally. Both Tirion fix attempts (`chalk` 6.0.1, `date-fns` 4.4.0) exited with code 1 immediately, so those upgrades were given up. Round 2 correctly skipped all three as already handled. |
| 2026-12-20 | `trial-2` (0.25 h, started from a normal terminal) | tirion (Claude plan) | First run with every model call going through Tirion. The Scout agent wrote correct risk notes (chalk 5+ is ESM-only, date-fns 3 dropped per-function requires). `ms` passed straight away. Tirion fixed both breaking upgrades in 1 attempt each: `chalk` 6.0.1 in 20 s (`require("chalk")` → `const { default: chalk } = require("chalk")`, `sample-app/src/index.js`) and `date-fns` 4.4.0 in 40 s (per-function requires → named imports, `sample-app/src/reminders.js`). No test files changed; all tests passed after each fix. All 3 committed on local branches (publishing off). Problem found: the Reporter's opening called the upgrades "untested" because the SonarQube gate had not run, though the tests passed. Fixed the same day: each upgrade now records `testsPassed`, and the Reporter is told tests and the gate are separate checks. |

## Other AI tools used

The rules ask for these to be listed in the README.

- **Claude Code** (2026-12-20): reviewed the idea against the rules, ran trial-2, wrote
  the `tirion` Omega model provider (`app/src/tirion-model.ts`) and its test,
  fixed the Reporter's "untested" wording, made the crew load `app/.env`, set up
  the SonarQube MCP Server for Tirion (`tirion-settings.toml`,
  `scripts/sonarqube-mcp.sh`), and wrote this document.

## Not done yet

- A bigger target than `sample-app/` (3 outdated packages), so the 6-hour log
  has real work all night.
- The real 6+ hour run, saved in `runs/`.
- Pull-the-plug test on the real run, recorded for the video.
- Remove or use the unused Omega scaffold files (`omega.agent.json`,
  `tools.ts`).

## Evidence to show

For the video and the submission form:

- Tirion session screenshots and `tirion sessions show` output.
- Tirion listing SonarQube issues through the MCP server, fixing them, and the
  gate on SonarQube Cloud turning green after the push.
- `runs/<run>/night.log` and `morning-report.md` from the 6-hour run.
- The crash and the "resuming at step N of 6" line.
- A pull request where Tirion fixed a breaking upgrade and the SonarQube gate passed.
