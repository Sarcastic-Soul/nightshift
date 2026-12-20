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

Tirion is the main coding tool. The crew (`app/src/`), the sample app
(`sample-app/`), the overnight supervisor (`scripts/night.sh`) and the README
were written in Tirion sessions. From the afternoon of 2026-12-20, Claude Code
wrote each task as a prompt file and ran it through headless Tirion
(`tirion -C <repo> --mode build --prompt "@<file>"`), then reviewed the diff
and ran the checks before committing.

| Date | Tirion session | Model | Mode | What it built |
|---|---|---|---|---|
| 2026-12-20 | `sess_63e24f483314479a` | claude-opus-5-5 (Claude plan) | build, headless | Fix for a crash-recovery bug found while filming the pull-the-plug test after the real run. A `kill -9` during the `tirion-fix` step left the killed Tirion running for a few seconds as an orphan; it finished its edit, and on restart the resumed step ran Tirion again, which changed nothing, so the tests were never re-run and the crew gave up on an upgrade that was already fixed. Now a `tirion-fix` step that finds leftover source edits throws them away (event `leftover_discarded`), resets to `HEAD`, redoes the bump and starts Tirion from the clean state. 6 lines in `app/src/pipeline.ts`, 2 tests in `app/test/robustness.test.ts`; `tsc` and 51 of 51 tests passed. Checked for real: `kill -9` mid-fix on chalk 6, restart, "threw away leftover edits", Tirion fixed it in 1 attempt. 46 s, about $0.35. The real night did not hit this (its drill landed between rounds). |
| 2026-12-20 | `sess_743785de08b18d83`, `sess_702579ff84502b2e`, `sess_8f90dee6bf111782` | claude-opus-5-5 (Claude plan) | build, headless, two in parallel on separate files | Fixes from a pre-night review (see [Review before the night](#review-before-the-night)). Crew: network calls retried 3 times, a failed step ends the upgrade once as `failed` instead of wedging it every cycle, SonarQube fix loop waits for the analysis of the pushed commit and stops when Tirion changes nothing, a Claude usage limit makes the crew wait instead of giving packages up, whole process groups killed on timeouts, leftover child processes killed after a crash or the drill, stale `.git/index.lock` removed, `report` needs a run id, sample-app tests run on Node 22+. Report: drills and real crashes counted apart, an Interruptions section, a timeline that never drops incidents, problem PRs first, repeats grouped, local time zone. README corrections. 49 of 49 crew tests. About $9.84 together. |
| 2026-12-20 | `sess_98df54362117e279` | claude-opus-5-5 (Claude plan) | build, headless | Commit `391b743`: the root README (what the agents do, how to run them, other AI tools). The private hackathon notes moved to the git-ignored `docs/hackathon-notes.md`. 1 min 38 s, about $0.84. |
| 2026-12-20 | `sess_353b75893c0434bf` | claude-opus-5-5 (Claude plan) | build, headless | Commit `18bad5b`: the crew made ready for the overnight run. The clone's `origin` follows `NIGHTSHIFT_REPO_URL`; richer per-upgrade facts; the morning report rewritten (needs you, numbers, upgrade table, what broke and how it was fixed, the night hour by hour); `scripts/night.sh` supervisor (keep awake, restarts, pull-the-plug drill, tested with a fake crew); unused `omega init` scaffold removed; full `app/.env.example`. `tsc` and 25 of 25 tests passed. 10 min, about $3.76. |
| 2026-12-20 | `sess_dd61c1638f8f1658`, `sess_d7df223bed4d2a5a` | claude-opus-5-5 (Claude plan) | build, headless | Commit `c629116`: `sample-app/` grown into `remindme`, 9 modules and 23 old pinned dependencies, 60 tests, each dependency covered by a test that fails if its API changes. Checked with `analyze_code_snippet` through the SonarQube MCP Server (0 issues). The first session wrote the code but had no network for `npm install`; the second installed the packages (`--allow-network=registry.npmjs.org`) and ran the tests (60 of 60 on the first try). About $1.84 together. An earlier attempt, `sess_fbe84c876c5361e1`, stopped during `npm install` with no files changed. |
| 2026-12-20 | `sess_089283fea62ebb95` | claude-opus-5-5 (Claude plan) | build | Commit `27ed95d`: fixed the 2 SonarQube issues found through the SonarQube MCP Server (see [SonarQube issues found and fixed](#sonarqube-issues-found-and-fixed)). 156 events, about $0.71 (Tirion's estimate). |
| 2026-12-20 | `sess_c4a6122a486315c8` | claude-opus-5-5 (Claude plan, through Tirion's `claude-plan` provider) | build | Commits `d927794` (crew: scout, upgrader, Tirion worker, verifier, reporter, Omega durable pipeline, SonarQube client, tests, sample app) and `5ae08ba` (log why Tirion failed, short test-failure summaries). 984 events, 120 model calls, about $6.08 (Tirion's estimate). Ran `tsc --noEmit` and `npm test` itself to check its work. |

Screenshots and screen recordings of these sessions are kept by the author
for the video (Tirion v0.5.0, the `nightshift` workspace, the end-of-turn
summary); `tirion sessions show <id>` prints any of them again.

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
The project was started with `omega init`. The scaffold files it made that
the crew never used were removed on 2026-12-20 (commit `18bad5b`).

### Agents and roles (`app/src/crew.ts`)

Four Omega agents, each an `AgentSpec` run by `OmegaRuntime`:

| Agent | Job | Next in the pipeline |
|---|---|---|
| Scout | Finds outdated packages (`npm outdated`), orders them safest first, writes risk notes | Upgrader |
| Upgrader | Makes a branch, bumps the package, runs tests, opens the pull request and writes its description | Tirion (when tests break), then Verifier |
| Verifier | Waits for SonarQube's analysis of the pull request, reads the gate, writes the verdict, sends SonarQube issues back to Tirion | Reporter |
| Reporter | Writes the morning report from the event log | — |

The order of the work is fixed in code (`app/src/pipeline.ts`), and so are the
decisions that must be trusted (what to upgrade, did tests pass, did the gate
pass, merge or not). The agents write the judgement and the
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

For the real night the crew runs under `scripts/night.sh` (`npm run
night:supervised`): it keeps the laptop awake with `systemd-inhibit`, restarts
the crew after a crash (at most 20 times; each restart resumes the same run),
and can kill the crew's whole process group once on purpose
(`NIGHTSHIFT_PULL_PLUG_AFTER_MINUTES`) to prove the resume works. Its own log
is `runs/<run>/supervisor.log`, and the drill is written to `events.jsonl` so
the morning report shows it as a drill, not a real crash.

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
| 2026-12-20 | `sample-app/test/index.test.js`: "Add some tests to this file or delete it" (blocker). The file's tests ran through a shared table helper, so SonarQube saw no `test()` call in it | `javascript:S2187` | Analysis of the push with the grown sample app (`391b743`); listed by Tirion through the SonarQube MCP Server | Tirion, session `sess_c2f7c569afceb951` (headless, 39 s): the two helper calls became `for` loops calling `test()` directly; same 4 cases, same names and assertions, 60 of 60 tests pass | Passed → Passed (the gate counts only new-code conditions, but the issue was fixed anyway) |
| 2026-12-20 | `app/src/pipeline.ts:715`: object literal as default parameter (minor) | `typescript:S7737` | Analysis of `5573e5e` (the pre-night fixes); listed by Tirion through the SonarQube MCP Server | Tirion, session `sess_ba1cce516c9452b3` (headless, 1 min): destructured defaults instead | Passed → Passed |
| 2026-12-20 | `app/src/report.ts:305`: regular expression can backtrack (major) | `typescript:S8786` | Same analysis, same way | Same session: `/^(\S+@\S+) stopped on an error/` → `/^(\S+) stopped on an error/` plus a check that the word has an `@` inside it (same matches, linear time) | Passed → Passed |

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
during a night run. On the real run (`night-2026-12-20-08-26`) no gate failed, so the crew
sent no SonarQube issues to Tirion.

### What the crew does with SonarQube

What the code does (`app/src/sonar.ts`, `app/src/pipeline.ts`):

- After a pull request is opened, the verifier waits for SonarQube's analysis
  of it and reads the quality gate result and the issues.
- If the gate fails, the issues go to Tirion to fix, and the gate is checked
  again.
- A pull request merges only when the gate says OK, and only when
  `NIGHTSHIFT_AUTO_MERGE=1`. With no `SONAR_TOKEN`, the crew never claims the
  gate passed.

## Review before the night

On 2026-12-20, before the overnight run, Claude Code ran four read-only
review agents in parallel: one looked for ways the 6.5-hour run could break,
one tried all 23 upgrades in a throwaway copy (15 pass as they are, 8 majors
break and each has a code-only fix), one rendered morning reports from real
and made-up nights, and one checked the docs against the code and the rules.
Claude Code checked their main findings itself (for example, it reproduced
the "failed step cannot run again" journal error), then wrote the fixes as
prompts for Tirion (sessions above). The worst finding: one network error in
a step would have blocked that package and taken its slot in every later
round. Doc overclaims they found were corrected in `docs/`.

## Working together

| Level | Requirement | Status |
|---|---|---|
| Good | Built with Tirion, runs on Omega | Done |
| Better | Omega agents read SonarQube results and act on them | Done. Shown on a real pull request in `trial-3` (#1): the Verifier waited for SonarQube's analysis of the PR, read the gate (OK) and wrote its verdict as a PR comment |
| Best | Every code change goes through Tirion; nothing merges until SonarQube passes | Done. Shown in the real run (`night-2026-12-20-08-26`): 8 pull requests where the upgrade broke the tests, Tirion fixed the code, and the SonarQube gate then passed (for example #27 zod 4, #20 js-yaml 5); the crew never edited code itself and merged nothing. Not shown on a real PR: a failed gate going back to Tirion (every gate passed first time); that path has only run against test fakes |

## Trust

Why a team could leave it running:

- Fixes must pass the project's own tests. Tirion is told not to roll back,
  skip or weaken tests.
- Nothing merges without a passing SonarQube gate, and auto-merge is off by
  default. With `NIGHTSHIFT_PUBLISH=0`, no branch or pull request is pushed.
- The morning report is written from the event log only, and lists crashes,
  restarts, failures and skipped packages.

## Trial runs

The trial logs are kept locally (`.work/`, git-ignored), not in the repo; the
real overnight run is committed in `runs/`, and is the last row below.

| Date | Run | Model | Result |
|---|---|---|---|
| 2026-12-20 | `trial-1` (0.02 h, started from inside a Tirion session) | echo | `ms` 2.1.2 → 2.1.3 passed and was committed locally. Both Tirion fix attempts (`chalk` 6.0.1, `date-fns` 4.4.0) exited with code 1 immediately, so those upgrades were given up. Round 2 correctly skipped all three as already handled. |
| 2026-12-20 | `trial-2` (0.25 h, started from a normal terminal) | tirion (Claude plan) | First run with every model call going through Tirion. The Scout agent wrote correct risk notes (chalk 5+ is ESM-only, date-fns 3 dropped per-function requires). `ms` passed straight away. Tirion fixed both breaking upgrades in 1 attempt each: `chalk` 6.0.1 in 20 s (`require("chalk")` → `const { default: chalk } = require("chalk")`, `sample-app/src/index.js`) and `date-fns` 4.4.0 in 40 s (per-function requires → named imports, `sample-app/src/reminders.js`). No test files changed; all tests passed after each fix. All 3 committed on local branches (publishing off). Problem found: the Reporter's opening called the upgrades "untested" because the SonarQube gate had not run, though the tests passed. Fixed the same day: each upgrade now records `testsPassed`, and the Reporter is told tests and the gate are separate checks. |
| 2026-12-20 | `trial-3` (publishing on, 1 upgrade, against the grown 23-dependency sample app) | tirion (Claude plan) | First run end to end on GitHub. The Scout planned `escape-html` 1.0.2 → 1.0.3 (patch, lowest risk) and held the other 22 for later rounds. Tests passed; the Upgrader pushed the branch and opened pull request #1 with a description written by the agent; SonarQube Cloud analysed the PR in about 30 s, gate OK; the Verifier wrote its verdict ("ready to merge, with a manual merge required") as a PR comment and left it open (auto-merge off). Stopped with Ctrl+C after the round (exit 130, logged as a clean stop). PR #1 was then closed and its branch deleted, so the overnight run starts clean. |
| 2026-12-20 | `drill-1` (5 min under `scripts/night.sh`, publishing off, echo model) | echo | Test of the supervisor's pull-the-plug drill with the real crew. 3 patch upgrades committed locally; after 1 min the supervisor sent SIGKILL to the crew's whole process group (exit 137), restarted it 20 s later, and the crew logged "the last shift died without stopping ... restarting from the journal", replayed the finished round (3 steps) and upgrades (6 steps each) from the Omega journal without redoing them, and ended the shift normally (exit 0). The morning report listed the drill as deliberate (🔌) and the restart separately. |
| 2026-12-20 | `night-2026-12-20-08-26`, the real run (6.5 h under `scripts/night.sh`, publishing on, auto-merge off, drill at 140 min). Committed in `runs/night-2026-12-20-08-26/` | tirion (Claude plan) | 13:56 to 20:26 IST, 13 rounds of 2 upgrades. 24 pull requests opened (#4 to #27), all with passing tests and a passing SonarQube gate, all left open for a human. 16 upgrades passed as they were. 8 majors broke the tests and Tirion fixed each in 1 attempt, 19 to 71 s each, changing only `sample-app/src/` files: chalk 6, cron-parser 5.10.7 and 5.11.0, csv-stringify 6, date-fns 4, js-yaml 5, pretty-ms 10, zod 4. Every gate passed first time, so the "gate failed → Tirion" path did not run. The drill (SIGKILL to the crew's process group at 16:16) landed while the crew was waiting between rounds, not mid-step; the crew was back in 31 s, replayed round 5 and its two upgrades from the journal, and carried on (the restart moved the next round about 20 min later). No real crashes, no failed steps, exit 0, no processes left. Loose end the report points out itself: cron-parser 5.11.0 came out during the night, so the crew opened a second PR (#18) next to #14; #14 was closed by hand afterwards. |
| 2026-12-20 | `video-plug` (filmed for the demo video, publishing off, 9 upgrades, browser terminal) | echo for the agents' text, real Tirion for the fix | 8 patch and minor upgrades passed; chalk 6 broke the tests and went to Tirion; `pkill -9 -f src/main.ts` in the middle of Tirion's fix; on restart the crew stopped the leftover Tirion, logged "resuming at step 4 of 6 (tirion-fix)", replayed the 8 finished upgrades, threw away the killed run's leftover edits, and Tirion fixed chalk in 1 attempt. The first take of this test found the bug fixed in `23b4174` (without the fix the crew gave up on chalk). Log kept locally in `.work/trial-runs/video-plug/`. |

## Other AI tools used

The rules ask for these to be listed in the README (it has the same list).

- **Claude Code** (Anthropic), 2026-12-20, for planning and review:
  - reviewed the idea against the rules and the scorecard;
  - wrote the prompts that Tirion ran headless, reviewed Tirion's diffs, ran
    the checks (`tsc`, `npm test`, `bash -n`) and the trial runs, and made the
    git commits and pushes;
  - set up SonarQube Cloud with the user, and the SonarQube MCP Server for
    Tirion (`tirion-settings.toml` through `tirion mcp add`);
  - cut the screen recordings into clips for the video, and made the demo
    video with a local pipeline: wrote the script, recorded the browser with
    Playwright, narration by Kokoro text-to-speech, animation by Remotion. The
    pull-the-plug part is a real `kill -9` of a real crew run (publishing off,
    a stub model for the agents' text, real Tirion for the fix); its log is
    kept locally in `.work/trial-runs/video-plug/`;
  - ran four read-only review agents before the night and turned their
    findings into Tirion prompts;
  - wrote `docs/tool-usage.md` and `docs/submission.md`.
- Code that Claude Code wrote directly, not through Tirion:
  - `app/src/tirion-model.ts` and `app/test/tirion-model.test.ts` (the first
    version; Tirion later added `--reasoning-effort low`);
  - the wiring of the `tirion` model into `app/src/crew.ts` and `app/src/main.ts`
    (`crewFor`);
  - the Reporter fix that keeps "tests passed" and "SonarQube gate" apart
    (`testsPassed` in `app/src/pipeline.ts`, `reporterBrief` and `testsText`
    in `app/src/report.ts`, the Reporter instruction in `app/src/crew.ts`,
    and their tests), commit `3d95934`;
  - loading `app/.env` in `app/src/main.ts`, commit `e9a224c`;
  - `scripts/sonarqube-mcp.sh`;
  - in review, two edits to Tirion's README: the sample-app section (to match
    the grown app) and the SonarQube project link.

Everything else in `app/src/`, `sample-app/`, `scripts/night.sh` and the
README was written by Tirion.

## Not done yet

- The "SonarQube gate failed → Tirion fixes → gate passes" path on a real
  pull request. It is built and covered by tests with fakes, but every gate on
  the night passed first time.

## Evidence to show

For the video and the submission form:

- Tirion session screenshots and `tirion sessions show` output.
- Tirion listing SonarQube issues through the MCP server, fixing them, and the
  gate on SonarQube Cloud turning green after the push.
- `runs/<run>/night.log` and `morning-report.md` from the 6-hour run.
- The crash and the "resuming at step N of 6" line.
- A pull request where Tirion fixed a breaking upgrade and the SonarQube gate passed.
