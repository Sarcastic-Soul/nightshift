# Night Shift

A crew of Omega agents that keeps a Node.js project's dependencies up to date overnight. When an upgrade breaks the tests, Tirion fixes the code. Nothing merges until the SonarQube Cloud quality gate passes.

Why: Dependabot and Renovate open a pull request for each new version. When the new version breaks the tests, they stop, and a person has to fix the code. Night Shift fixes the break itself. It hands the failing tests to Tirion, checks the fix, and only then opens the pull request. In the morning you read one report instead of a pile of red pull requests.

## What happens overnight

The shift lasts 6.5 hours by default. Every 30 minutes the crew starts a new round:

1. **Scout** runs `npm outdated` in its own clone of the target repo, orders the upgrades safest first (patch, then minor, then major) and writes a risk note for each. It hands the list to the Upgrader.
2. **Upgrader** makes a branch per package, bumps the version and runs `npm test`. If they fail, it hands the failure to Tirion. Once the tests pass, it pushes the branch and opens the pull request, then hands it to the Verifier.
3. **Tirion** (headless) changes the application code until the tests pass with the new version. A guard throws the fix away if the package was rolled back or files were deleted, and the tests run again after every attempt. If Tirion fails twice, the crew gives up on that package and moves on.
4. **Verifier** waits for SonarQube Cloud to analyse the pull request and reads the quality gate. If the gate fails, it sends the SonarQube issues back to Tirion. It writes a verdict and merges only when the gate is OK and auto-merge is on.
5. **Reporter** writes the morning report from the event log.

```mermaid
flowchart LR
  S[Scout<br/>npm outdated, plan] --> U[Upgrader<br/>branch, bump, npm test, open PR]
  U -- tests pass, PR open --> V[Verifier<br/>SonarQube gate]
  U -- tests fail --> T[Tirion<br/>fix the code]
  T -- fix kept, tests pass --> U
  T -- fails twice --> G[give up, report it]
  V -- gate failed: issues --> T
  V -- gate OK --> M[merge if auto-merge is on,<br/>else wait for a human]
  V --> R[Reporter<br/>morning report]
  G --> R
```

Decisions stay in code: what to upgrade, whether the tests and the gate passed, whether to merge. The agents only write text (risk notes, pull request descriptions, verdicts, the report's opening). If a model call fails, the crew uses built-in text and logs that it did.

## How it uses Tirion

- **Tirion built the project.** The crew in `app/src/`, the sample app and the fixes for the SonarQube issues were written in Tirion sessions. [`docs/tool-usage.md`](docs/tool-usage.md) lists the sessions, their commits, and the issues fixed.
- **Tirion is the crew's only code fixer.** `app/src/tirion.ts` runs `tirion --prompt` in build mode inside the crew's clone. The prompt forbids downgrading or pinning the package back, deleting or skipping tests, and weakening assertions. Code checks only part of that: after each attempt a guard in `app/src/pipeline.ts` throws the change away if the package was rolled back (it is no longer at the new version) or if files were deleted, and the tests must pass again. Skipping or weakening a test is forbidden by the prompt only; no code checks for it, so read Tirion's diff in the pull request. The crew itself never edits source code; it only bumps versions, runs checks, commits and opens pull requests.
- **Tirion is the agents' model.** With `NIGHTSHIFT_MODEL=tirion`, the Omega agents get their text from headless Tirion (`app/src/tirion-model.ts`: ask mode, every tool denied, in an empty temp folder). The run uses whatever model Tirion is signed in to, so it needs no model API key.
- **Tirion reads SonarQube through the SonarQube MCP Server.** `tirion-settings.toml` registers a `sonarqube` MCP server for this workspace, and `scripts/sonarqube-mcp.sh` starts Sonar's `sonarsource/sonarqube-mcp` image read-only in Docker. In a Tirion session this lets Tirion list open issues, read the rules and check its fixes.

## How it uses Omega

- The Scout, Upgrader, Verifier and Reporter are Omega `AgentSpec`s run by `OmegaRuntime` (`app/src/crew.ts`), with `@future-agi/omega-core` 1.5.0 running locally.
- Every unit of work is an Omega durable task (`app/src/pipeline.ts`), journaled by `FileOmegaDurableTaskJournalStore` to `runs/<run>/journal.jsonl`:
  - a scan round has 3 steps: `sync`, `scan`, `plan`;
  - an upgrade has 6 steps: `prepare`, `bump`, `test`, `tirion-fix`, `open-pr`, `verify-gate`.
- Model providers: `echo` (Omega's `EchoModelProvider`, no model), `tirion` (our own Omega `ModelProvider`, `TirionModelProvider`), or any Omega `vendor:model` spec through `createProviderFromModel`.

## How it uses SonarQube Cloud

- Project: https://sonarcloud.io/project/overview?id=Sarcastic-Soul_nightshift (organization `sarcastic-soul`). Every push to `main` and every pull request is analysed.
- The quality gate is the default "Sonar way", unchanged, and it must pass on `main`.
- For each pull request, the Verifier (`app/src/sonar.ts`) waits for the analysis, then reads the gate status and the open issues through the SonarQube Web API.
- If the gate fails, the issues (file, line, rule, message) go to Tirion. A SonarQube fix that breaks the tests or the upgrade is thrown away.
- A pull request merges only when the gate is OK. Without `SONAR_TOKEN` and `SONAR_PROJECT_KEY` the gate is reported as unavailable, never as passed.

## Pull the plug

The crew is built to be killed at any moment:

- Every step is written to `runs/<run>/journal.jsonl` when it starts and when it finishes.
- `runs/.active-run` holds the id of the unfinished run. Starting the crew again picks that run up instead of starting a new one. If the last shift died without stopping cleanly, it logs a crash.
- An unfinished upgrade logs, for example, "resuming at step 3 of 6". Finished steps replay from the journal and are not run again.

To try it, start `npm run night`, then:

- press Ctrl+C: the crew logs a clean stop (`stopped by SIGINT`) and exits; `npm run night` resumes the run the same way;
- or fake a crash: `kill -9` the node process that runs `src/main.ts` (not `npm`, which would leave it running), then run `npm run night` again; the restart logs a crash;
- or use the supervisor's drill (below).

The supervisor (`scripts/night.sh`) has a drill. With `NIGHTSHIFT_PULL_PLUG_AFTER_MINUTES=<n>`, it sends SIGKILL to the crew's whole process group (the crew and every Tirion it started) once, after n minutes, then restarts it. The drill is written to the run's logs, so the report can tell it apart from a real crash.

## The morning report

`runs/<run>/morning-report.md` is rebuilt after every round and written in full at the end of the shift. It contains:

- a one-line headline built from the log, not by a model ("20 PRs open (19 green, 1 gate not verified: #20), 1 upgrade given up (chalk), 1 drill and 1 real crash, all survived."), then an opening written by the Reporter agent;
- **Needs you this morning**: problems first (pull requests whose gate failed or was not verified, marked "do not merge yet"; upgrades given up or failed; rejected fixes; packages that stopped on an error), then one line listing the pull requests with a green gate;
- **What went wrong**: every problem in time order, repeats grouped ("×13 … (first 23:31, last 05:31)"), including SonarQube gates that failed and were then fixed by Tirion;
- **The night in numbers**: upgrades by outcome, tests passed first time or only after Tirion, Tirion runs and fixes, gates passed, failed, fixed by Tirion or not verified, minutes of work (including waiting for SonarQube), real crashes, pull-the-plug drills and clean stops;
- **Interruptions**: drills, real crashes and clean stops in time order, each with its downtime and the step the work resumed at, or "never resumed";
- a table of every upgrade (tests, Tirion, SonarQube gate, outcome, pull request), and what broke, what SonarQube flagged and which files Tirion changed;
- **The night, hour by hour**: incidents are always shown; on a long night routine rounds fold into one line and each hour says how many routine events it left out;
- **Left for another night**: packages not reached, skipped, given up or stopped on an error.

Times are in the machine's time zone, or `NIGHTSHIFT_REPORT_TZ` if set; the report names the zone once. A shift that never logged its end is reported up to its last event, marked "did not finish". The report is written from the event log (`events.jsonl`) only. What the log does not record is reported as "not run" or "not recorded". Runs and their reports are in [`runs/`](runs/).

## Run it

Prerequisites:

- Node.js 22.18 or newer.
- Tirion installed and signed in to a model.
- `gh` signed in to the GitHub account of the target repo, and SSH push access to it.
- A SonarQube Cloud project for the target repo and a user token.
- Docker, only for the SonarQube MCP Server.
- On Linux, `systemd-inhibit`, which `scripts/night.sh` uses to keep the machine awake. Without it the supervisor warns and carries on, and the machine may sleep.

Setup:

```sh
cd app
npm ci
cp .env.example .env   # then fill it in; .env is git-ignored
```

Commands, from `app/`:

| Command | What it does |
|---|---|
| `npm test` | Runs the crew's tests (fakes only: no network, GitHub or Tirion). |
| `npm run night` | One shift in the foreground. |
| `npm run night:supervised` (or `bash scripts/night.sh` from the repo root) | The unattended run: keeps the machine awake, restarts the crew after a crash (at most 20 times), optional pull-the-plug drill. |
| `npm run report -- <runId>` | Rebuilds the morning report of a run from its logs. The run id (a folder name in `runs/`) is required. |

The most important settings (all of them, with comments, are in [`app/.env.example`](app/.env.example)):

| Setting | Default | Meaning |
|---|---|---|
| `NIGHTSHIFT_REPO_URL` | `https://github.com/<NIGHTSHIFT_GITHUB_REPO>.git` | Repo the crew clones and pushes to. |
| `NIGHTSHIFT_GITHUB_REPO` | `Sarcastic-Soul/nightshift` | `owner/name` for pull requests. |
| `NIGHTSHIFT_APP_SUBDIR` | `sample-app` | The npm package whose dependencies are watched. |
| `NIGHTSHIFT_MODEL` | `echo` (`.env.example` sets `tirion`) | `echo`, `tirion` or `vendor:model`. |
| `NIGHTSHIFT_SHIFT_HOURS` | `6.5` | Length of the shift. |
| `NIGHTSHIFT_CYCLE_MINUTES` | `30` | Minutes between scan rounds. |
| `NIGHTSHIFT_PUBLISH` | `0` | Push branches and open pull requests. |
| `NIGHTSHIFT_AUTO_MERGE` | `0` | Merge once tests and the gate pass. |
| `TIRION_MAX_ATTEMPTS` | `2` | Tirion attempts per failing upgrade and per failed gate. |
| `TIRION_TIMEOUT_MINUTES` | `20` | Time limit for one Tirion fix. |
| `SONAR_TOKEN`, `SONAR_PROJECT_KEY` | empty | Needed to read the quality gate. |
| `NIGHTSHIFT_PULL_PLUG_AFTER_MINUTES` | empty | Supervisor drill: kill the crew once after n minutes. |
| `NIGHTSHIFT_REPORT_TZ` | the machine's zone | Time zone of the morning report's times, e.g. `Europe/Berlin`. |

Safe defaults: publishing and auto-merge are off. With `NIGHTSHIFT_PUBLISH=0`, every upgrade stays on a local branch in the crew's clone (`.work/target`) and no branch or pull request is pushed. (The crew still clones the target repo from GitHub, and sends prompts to the model Tirion is signed in to.) With publishing on and auto-merge off, pull requests wait for a human.

## The sample app

`sample-app/` is the target: `remindme`, a small reminders tool for a team (CommonJS, tested with `node --test`). It reads team settings from YAML and `.env` text, validates new reminders, computes cron schedules, formats durations, exports CSV and an HTML digest, and has a small CLI.

Its 23 dependencies are pinned to old versions on purpose (`chalk`, `commander`, `cron-parser`, `csv-stringify`, `date-fns`, `dayjs`, `debug`, `dotenv`, `escape-html`, `humanize-duration`, `js-yaml`, `lodash`, `marked`, `minimist`, `ms`, `nanoid`, `pluralize`, `pretty-ms`, `semver`, `slugify`, `uuid`, `validator`, `zod`), and every one of them is exercised by a test that fails if its API changes (60 tests). That gives the crew a full night of real work: patch and minor bumps that pass as they are, and major bumps that change APIs and need Tirion to change the code.

## Repository layout

```text
app/                      the crew (TypeScript, Omega)
  src/main.ts             entry point: picks or resumes the run, loops the rounds, writes the report
  src/pipeline.ts         the work as Omega durable tasks (3 steps per round, 6 per upgrade)
  src/crew.ts             the Scout, Upgrader, Verifier and Reporter agents
  src/tirion.ts           headless Tirion as the code fixer, and its prompts
  src/tirion-model.ts     Omega model provider backed by headless Tirion
  src/sonar.ts            SonarQube Cloud client (gate status and issues of a pull request)
  src/upgrades.ts         reads npm outdated and plans the safest upgrades first
  src/report.ts           turns events.jsonl into morning-report.md
  src/log.ts, exec.ts, config.ts   logging, running programs, settings
  test/                   tests with fake git, npm, gh, Tirion and SonarQube
  .env.example            every setting, with comments
sample-app/               the target app with outdated dependencies
scripts/night.sh          unattended supervisor (keep awake, restart, pull-the-plug drill)
scripts/sonarqube-mcp.sh  starts the SonarQube MCP Server for Tirion
tirion-settings.toml      registers the SonarQube MCP Server in Tirion
docs/tool-usage.md        how the project uses Tirion, Omega and SonarQube Cloud
runs/                     run logs and morning reports
```

## AI tools used besides Tirion

**Claude Code** (Anthropic), used for planning and review. It wrote the prompts that Tirion ran headless, reviewed Tirion's diffs, ran checks and trial runs, made git commits, set up SonarQube Cloud and the SonarQube MCP Server with me, and wrote `docs/`.

It also wrote these parts of the code directly:

- `app/src/tirion-model.ts` and its test;
- the Reporter's fix that keeps "tests passed" and "SonarQube gate" apart;
- wiring the `tirion` model into `crew.ts` and `main.ts` (`crewFor`);
- loading `app/.env` in `main.ts`;
- `scripts/sonarqube-mcp.sh`.

It also edited two sections of this README during review.

The demo video was made by Claude Code with a local video pipeline: it wrote the script, drove the browser recording (Playwright), and built the video. The narrator's voice is Kokoro text-to-speech, and the animation is rendered with Remotion. The crew, the `kill -9` and Tirion's fixes shown in it are real runs.

Everything else in `app/src/`, `sample-app/` and `scripts/night.sh` was written by Tirion.

## License

MIT, see [`LICENSE`](LICENSE).
