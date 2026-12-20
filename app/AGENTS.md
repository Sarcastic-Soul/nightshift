# Night Shift crew: working rules

Night Shift is an overnight crew of Omega agents that keeps the npm dependencies of a target repo
up to date. It scans for outdated packages, upgrades them, hands broken code to Tirion, opens pull
requests and waits for the SonarQube Cloud quality gate. Everything it does is logged in `runs/<runId>/`
at the repo root.

## What each file in `src/` does

- `main.ts`: entry point. Picks or resumes the run (`runs/.active-run`), holds the shift lock, loops scan cycles until the deadline and writes the morning report. `npm run report -- <runId>` only rewrites the report.
- `pipeline.ts`: the work, as Omega durable-task epochs that survive a crash: `cycle-<n>` (sync, scan, plan) and `upgrade-<pkg>@<version>` (prepare, bump, test, tirion-fix, open-pr, verify-gate).
- `upgrades.ts`: reads `npm outdated`, classifies bumps and plans the safest upgrades first.
- `tirion.ts`: the only way code changes: headless Tirion in build mode, plus the prompts for test failures and SonarQube issues.
- `tirion-model.ts`: an Omega model provider that gets the agents' text from headless Tirion (ask mode, every tool denied, low reasoning effort).
- `crew.ts`: the Scout, Upgrader, Verifier and Reporter agents. They only write text, and fall back to built-in text when a model call fails.
- `sonar.ts`: SonarQube Cloud Web API client (gate status and open issues of a pull request).
- `report.ts`: turns `events.jsonl` into `morning-report.md`.
- `log.ts`: per run, `night.log` (for people) and `events.jsonl` (for the report).
- `exec.ts`: runs programs without a shell. It is injected so tests can fake git, npm, gh and tirion.
- `config.ts`: every setting, read from the environment or `app/.env` (see `.env.example`).

`../scripts/night.sh` (`npm run night:supervised`) is the unattended supervisor. It keeps the machine
awake, restarts the crew after a crash and can run a pull-the-plug drill.

## Rules

- Decisions stay in code: what to upgrade, whether tests and the gate passed, whether to merge. Agents only write prose (risk notes, PR bodies, verdicts, the report opening) and never decide.
- Every change to the target repo's source goes through Tirion (`TirionWorker`). The crew itself only bumps versions, runs checks, commits and opens pull requests.
- The report states only what the event log says. Never claim a check passed when the log does not say so; write "not run" or "not recorded".
- Keep old `events.jsonl` files readable: fields added to logged data are optional when read back.
- Keep the code clean for the SonarQube "Sonar way" gate: no duplicated blocks, no unused code.

## Checks

Run from `app/`:

```sh
npx tsc --noEmit
npm test
bash -n ../scripts/night.sh
```

The tests use fakes (`Exec`, an in-memory journal, a fake `fetch`). They never touch the network, GitHub or Tirion.
