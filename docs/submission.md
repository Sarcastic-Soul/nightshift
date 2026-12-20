# Submission checklist

The WeMakeDevs submission form, field by field, with where each answer comes
from and its status. Submissions close **Wed, Dec 23, 2026, 11:59 PM IST**.

## Part 1 and 2: the project

| Field | Required | What it needs | Source / plan | Status |
|---|---|---|---|---|
| Project title | yes | Name the project is listed under | "Night Shift" or a sharper name | to decide |
| Demo video | yes | 3 min or less, YouTube or Loom, public or unlisted. Must show **Tirion building the project**, **the agents at work**, and **the pull-the-plug test** | Clips in `~/Videos/Screencasts/nightshift-clips/` (Tirion + SonarQube fix, gate passing). Still to film: agents at work, pull-the-plug | partly filmed |
| GitHub repository | yes | Public, started during the hackathon. README explains what the agents do and how to run them, and lists AI tools used besides Tirion | https://github.com/Sarcastic-Soul/nightshift (public). Root README is still hackathon notes; needs rewriting, with Claude Code listed | README to write |
| SonarQube Cloud project | yes | Gate passing on `main` | https://sonarcloud.io/project/overview?id=Sarcastic-Soul_nightshift (gate Passed on 2026-12-20) | done, keep it green |
| Run log | yes | Link to the log in `runs/`. At least 6 hours unattended during the hackathon, with timestamps | `runs/<run>/night.log` from the real run | not run yet |
| What chore do your agents take care of, and how do they work? | yes | Which agents, how they hand off, how they use Tirion and SonarQube, how they resume after the plug is pulled | Draft from `docs/tool-usage.md` (Omega, Tirion, SonarQube sections) after the real run | draft later |
| How far did you take Tirion, Omega and SonarQube? | yes | One choice: Good / Better / Best | Aim: **Best** ("Omega agents hand every code change to Tirion, and nothing merges until SonarQube passes it"). Only claim it once a real run shows a PR going through Tirion and the SonarQube gate | Best is built, not yet shown |

## Part 3: the morning report

| Field | Required | What it needs | Source / plan | Status |
|---|---|---|---|---|
| Your morning report | yes (link) | Whatever the agents left after a night's run. "A report that admits what went wrong beats one that only shows the wins." | `runs/<run>/morning-report.md` from the real run (also enters the Best Morning Report bonus). Could also be posted to Discord/Slack | not run yet |

## Part 3: feedback (goes to Sonar and Future AGI)

| Field | Required | Notes to use |
|---|---|---|
| What did you like about Tirion, and what would you improve? | yes | Liked: headless `--prompt` made it the crew's fixer and the agents' model (Claude plan through `claude-plan`, no API key); fixed chalk 6 and date-fns 4 breaks in one try each; `/trust` review before running checked-in MCP servers. Broke / missing: `tirion --prompt` started from inside a Tirion session exits 1 with no reason; Vortex needs a paid plan, so no built-in SonarQube checks on the Free plan; a server argument that only *names* an env var (`SONARQUBE_TOKEN`) is treated as a secret and the server is dropped; values from `.env` are redacted in prompts even when not secret (project key); first `git push` fails in the sandbox (SSH config permissions) |
| What did you like about Omega, and what would you improve? | yes | Liked: durable task journal (`runOmegaDurableTaskEpoch`, `planOmegaDurableTaskRecovery`, `FileOmegaDurableTaskJournalStore`) made pull-the-plug resume easy; pluggable `ModelProvider` let us run agents on headless Tirion; many built-in providers (Nebius included). Missing / rough: no built-in provider for a coding-agent CLI or a Claude subscription; `omega init` scaffold files we did not use (`omega.agent.json`, `tools.ts`); add more from the real run |

## Part 4: optional

| Field | Notes |
|---|---|
| Links to social media posts (up to 10) | Post on **both** X and LinkedIn, say it's for the Night Shift hackathon, tag Sonar (@SonarSource), Future AGI (@FutureAGI_), WeMakeDevs (@WeMakeDevs). Must be live before submissions close. Keychron keyboard draw |

## Before submitting

- [ ] Real 6+ hour run done, log and morning report committed in `runs/`
- [ ] Pull-the-plug test done on the real run (and filmed)
- [ ] README rewritten (what the agents do, how to run, license, other AI tools)
- [ ] Gate still passing on `main` after the last push
- [ ] Video cut to 3 minutes or less, uploaded public or unlisted
- [ ] Answers written; "how far" answer matches what the run shows
- [ ] Optional: X and LinkedIn posts live
