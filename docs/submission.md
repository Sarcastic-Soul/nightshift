# Submission checklist

The WeMakeDevs submission form, field by field, with where each answer comes
from and its status. Submissions close **Wed, Dec 23, 2026, 11:59 PM IST**.

## Part 1 and 2: the project

| Field | Required | What it needs | Source / plan | Status |
|---|---|---|---|---|
| Project title | yes | Name the project is listed under | **Night Shift** (suggested: "Night Shift: dependency upgrades that fix their own breakage") | draft below |
| Demo video | yes | 3 min or less, YouTube or Loom, public or unlisted. Must show **Tirion building the project**, **the agents at work**, and **the pull-the-plug test** | Clips in `~/Videos/Screencasts/nightshift-clips/` (Tirion + SonarQube fix, gate passing). Still to film: agents at work (the run's `night.log`, a crew pull request with the verifier's comment), pull-the-plug (live, `kill -9` then restart and "resuming at step N of 6"; the night run also has a drill at 140 min) | made: `demo-video-pipeline/output/nightshift/upload/video.mp4` (2:24), still to upload |
| GitHub repository | yes | Public, started during the hackathon. README explains what the agents do and how to run them, and lists AI tools used besides Tirion | https://github.com/Sarcastic-Soul/nightshift (public). README written by Tirion (`391b743`), Claude Code listed | done |
| SonarQube Cloud project | yes | Gate passing on `main` | https://sonarcloud.io/project/overview?id=Sarcastic-Soul_nightshift (gate Passed on 2026-12-20) | done, keep it green |
| Run log | yes | Link to the log in `runs/`. At least 6 hours unattended during the hackathon, with timestamps | https://github.com/Sarcastic-Soul/nightshift/blob/main/runs/night-2026-12-20-08-26/night.log (6.5 h, 13:56 to 20:26 IST on 2026-12-20; also `supervisor.log`) | done |
| What chore do your agents take care of, and how do they work? | yes | Which agents, how they hand off, how they use Tirion and SonarQube, how they resume after the plug is pulled | See [draft answers](#draft-answers) | drafted with the night's numbers |
| How far did you take Tirion, Omega and SonarQube? | yes | One choice: Good / Better / Best | Aim: **Best** ("Omega agents hand every code change to Tirion, and nothing merges until SonarQube passes it"). Claim it only once the night run shows a pull request that Tirion fixed and that passed the gate | Best: shown in the night run. 8 pull requests where Tirion fixed the code and the gate passed (for example zod #27, js-yaml #20). The "gate failed → Tirion" path did not run that night (every gate passed first time) |

## Part 3: the morning report

| Field | Required | What it needs | Source / plan | Status |
|---|---|---|---|---|
| Your morning report | yes (link) | Whatever the agents left after a night's run. "A report that admits what went wrong beats one that only shows the wins." | https://github.com/Sarcastic-Soul/nightshift/blob/main/runs/night-2026-12-20-08-26/morning-report.md (also enters the Best Morning Report bonus) | done |

## Part 3: feedback (goes to Sonar and Future AGI)

| Field | Required | Notes to use |
|---|---|---|
| What did you like about Tirion, and what would you improve? | yes | Liked: headless `--prompt` made it the crew's fixer and the agents' model (Claude plan through `claude-plan`, no API key); fixed chalk 6 and date-fns 4 breaks in one try each; `/trust` review before running checked-in MCP servers. Broke / missing: `tirion --prompt` started from inside a Tirion session exits 1 with no reason; Vortex needs a paid plan, so no built-in SonarQube checks on the Free plan; a server argument that only *names* an env var (`SONARQUBE_TOKEN`) is treated as a secret and the server is dropped; values from `.env` are redacted in prompts even when not secret (project key); first `git push` fails in the sandbox (SSH config permissions) |
| What did you like about Omega, and what would you improve? | yes | Liked: durable task journal (`runOmegaDurableTaskEpoch`, `planOmegaDurableTaskRecovery`, `FileOmegaDurableTaskJournalStore`) made pull-the-plug resume easy; pluggable `ModelProvider` let us run agents on headless Tirion; many built-in providers (Nebius included). Missing / rough: no built-in provider for a coding-agent CLI or a Claude subscription; `omega init` makes many scaffold files a small project does not need (we removed them); add more from the real run |

## Part 4: optional

| Field | Notes |
|---|---|
| Links to social media posts (up to 10) | Post on **both** X and LinkedIn, say it's for the Night Shift hackathon, tag Sonar (@SonarSource), Future AGI (@FutureAGI_), WeMakeDevs (@WeMakeDevs) on X, and the Sonar, Future AGI and WeMakeDevs company pages on LinkedIn. Must be live before submissions close. Keychron keyboard draw |

## Before submitting

- [x] Real 6+ hour run done, log and morning report committed in `runs/` (`night-2026-12-20-08-26`)
- [x] Pull-the-plug drill done on the real run (16:16 IST, between rounds; back in 1 min)
- [x] Pull-the-plug filmed live, mid-step (during Tirion's fix), for the video
- [x] README rewritten (what the agents do, how to run, license, other AI tools)
- [x] Gate still passing on `main` after the last push (OK on 2026-12-20 at `135561b`, with `runs/` pushed; 0 open issues)
- [ ] Video cut to 3 minutes or less, uploaded public or unlisted
- [ ] Answers written; "how far" answer matches what the run shows
- [ ] Optional: X and LinkedIn posts live
- [ ] Optional: star https://github.com/future-agi/omega before Dec 23 (prize draw in the rules)
- [ ] Quality gate is still the default "Sonar way", unchanged (the rules ask for the event's gate, unchanged)

## Draft answers

Filled in from the morning report of `night-2026-12-20-08-26`. Plain text, ready to paste.

### Project title

Night Shift

### What chore do your agents take care of, and how do they work?

Night Shift keeps a Node.js project's dependencies up to date overnight, including the upgrades that break the code. Dependabot and Renovate open a pull request and stop when the tests go red; Night Shift fixes the break.

Four Omega agents (Scout, Upgrader, Verifier, Reporter) and Tirion work as a crew. The order of the work is fixed in code, and each agent writes the text for its step. Every 30 minutes the Scout runs npm outdated, orders the upgrades safest first and writes a risk note for each. The Upgrader makes a branch, bumps the package and runs the tests. If they fail, it hands the failure to headless Tirion, which changes the application code until the tests pass. Tirion's prompt forbids rolling the package back and skipping or weakening tests, and a guard throws away any fix that rolls the package back or deletes files. The Upgrader then pushes the branch and opens the pull request, and the Verifier waits for SonarQube Cloud to analyse it and reads the quality gate. If the gate fails, the SonarQube issues go back to Tirion. Nothing merges unless the gate passes. The Reporter writes the morning report from the event log.

Every step is an Omega durable task, written to a journal when it starts and when it ends. When the plug is pulled, the crew restarts, picks the same run back up and logs "resuming at step N of 6" without redoing finished steps. A supervisor script keeps the laptop awake, restarts the crew after a crash, and pulled the plug on purpose once during the night (SIGKILL to the whole crew); the crew was back within a minute, replayed the finished work from the journal and carried on with the same run.

The agents run on headless Tirion as their model (our own Omega model provider), so the whole crew runs on a Claude plan with no model API key. Tirion also built the project: the crew, the sample app, the README and the SonarQube fixes, which it found through the SonarQube MCP Server.

On 2026-12-20 the crew ran 6.5 hours unattended (13 rounds) against a sample app with 23 out-of-date dependencies. It opened 24 upgrade pull requests, all with passing tests and a passing SonarQube gate. 16 upgrades passed as they were; 8 major upgrades broke the tests (chalk 6, cron-parser 5 twice, csv-stringify 6, date-fns 4, js-yaml 5, pretty-ms 10, zod 4), and Tirion fixed each in one attempt, 20 to 70 seconds each. It restarted once, and that was our deliberate pull-the-plug drill; there were no real crashes. The morning report also points out its own loose end: a new cron-parser came out during the night, so the crew opened a second pull request for it, and the older one (#14) was closed by hand.

### How far did you take Tirion, Omega and SonarQube?

Best. Every code change goes through Tirion: the crew itself only bumps versions, runs checks and opens pull requests, and Tirion makes every code fix, both for broken tests and for failed SonarQube gates. Nothing merges until the SonarQube Cloud gate passes on the pull request (example: https://github.com/Sarcastic-Soul/nightshift/pull/27, zod 3 → 4: zod 4 dropped error.errors and changed the default "Required" message, so 3 tests failed; Tirion switched sample-app/src/validate.js to error.issues and restored the message, without touching the tests, and the gate passed). On the night every gate passed first time, so the path where a failed gate goes back to Tirion is built and tested but did not run on the night.

### Feedback: Tirion

Liked: headless --prompt made it easy to use Tirion both as the crew's code fixer and as the model behind the Omega agents, on a Claude plan with no API key. It fixed real breaking upgrades (chalk 6 ESM, date-fns 4 imports) in one try each. The SonarQube MCP Server worked well inside a session (list issues, show_rule, analyze_code_snippet), and /trust before running a checked-in MCP server is a good safety step.

Improve: tirion --prompt started from inside another Tirion session exits 1 with no reason. Vortex needs a paid plan, so the Free plan has no built-in SonarQube checks. An MCP server argument that only names an environment variable (SONARQUBE_TOKEN) is treated as a secret and the server is silently dropped. Values read from .env are redacted in output even when they are not secret (a project key). Unattended runs deny network by default, and the reason only shows at the end (an up-front warning would help).

### Feedback: Omega

Liked: the durable task journal (runOmegaDurableTaskEpoch, planOmegaDurableTaskRecovery, FileOmegaDurableTaskJournalStore) made the pull-the-plug resume simple and testable. The ModelProvider interface was small enough to plug in headless Tirion as a model. Many built-in providers.

Improve: no built-in provider for a coding-agent CLI or a chat subscription. omega init creates many scaffold files (blueprint, eval, simulation, workflow) that a small local project does not use; a minimal template would help. The durable task journal records a failed step, but that same step cannot then be run again ("journal transition conflict ... cannot replace failed with started"), so we had to count a failed step as handled for the rest of the night; a built-in way to retry a failed step would help.
