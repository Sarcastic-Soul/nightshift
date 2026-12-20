# 🌙 Night Shift morning report: night-2026-12-20-08-26, 2026-12-20

_All times are Asia/Calcutta time (UTC+5:30)._

**24 PRs open (24 green), 1 drill, survived.**

Good morning! The crew worked a full 6.5-hour shift (13:56 to 20:26 IST, 13 cycles) and opened 24 upgrade pull requests (#4–#27), every one with passing tests and a passing SonarQube gate. Sixteen upgrades passed their tests straight away. Eight major upgrades broke tests at first, and Tirion fixed each in one attempt: chalk, cron-parser, csv-stringify, date-fns, js-yaml, pretty-ms, zod, and a second cron-parser bump. One thing to tidy up is that cron-parser has two open PRs, #14 to 5.10.7 and #18 to 5.11.0, so you'll probably want to close the older one. There were no real crashes, and the only interruption was a planned pull-the-plug drill at 16:16, after which the crew was back within a minute.

## ☕ Needs you this morning

- ✅ **Ready for review:** 24 PRs with a green gate: [#4](https://github.com/Sarcastic-Soul/nightshift/pull/4) escape-html, [#5](https://github.com/Sarcastic-Soul/nightshift/pull/5) minimist, [#6](https://github.com/Sarcastic-Soul/nightshift/pull/6) ms, [#7](https://github.com/Sarcastic-Soul/nightshift/pull/7) slugify, [#8](https://github.com/Sarcastic-Soul/nightshift/pull/8) dayjs, [#9](https://github.com/Sarcastic-Soul/nightshift/pull/9) humanize-duration, [#10](https://github.com/Sarcastic-Soul/nightshift/pull/10) lodash, [#11](https://github.com/Sarcastic-Soul/nightshift/pull/11) validator, [#12](https://github.com/Sarcastic-Soul/nightshift/pull/12) chalk, [#13](https://github.com/Sarcastic-Soul/nightshift/pull/13) commander, [#14](https://github.com/Sarcastic-Soul/nightshift/pull/14) cron-parser, [#15](https://github.com/Sarcastic-Soul/nightshift/pull/15) csv-stringify, [#16](https://github.com/Sarcastic-Soul/nightshift/pull/16) date-fns, [#17](https://github.com/Sarcastic-Soul/nightshift/pull/17) debug, [#18](https://github.com/Sarcastic-Soul/nightshift/pull/18) cron-parser, [#19](https://github.com/Sarcastic-Soul/nightshift/pull/19) dotenv, [#20](https://github.com/Sarcastic-Soul/nightshift/pull/20) js-yaml, [#21](https://github.com/Sarcastic-Soul/nightshift/pull/21) marked, [#22](https://github.com/Sarcastic-Soul/nightshift/pull/22) nanoid, [#23](https://github.com/Sarcastic-Soul/nightshift/pull/23) pluralize, [#24](https://github.com/Sarcastic-Soul/nightshift/pull/24) pretty-ms, [#25](https://github.com/Sarcastic-Soul/nightshift/pull/25) semver, [#26](https://github.com/Sarcastic-Soul/nightshift/pull/26) uuid, [#27](https://github.com/Sarcastic-Soul/nightshift/pull/27) zod

## 😬 What went wrong

Nothing worth mentioning. 🎉

## 📊 The night in numbers

| | |
|---|---|
| Shift | 13:56 → 20:26 (6.5 h) |
| Scan cycles | 13 |
| Upgrades tried | 24 |
| Upgrades merged | 0 |
| Pull requests waiting for you | 24 |
| Committed locally only | 0 |
| Gave up | 0 |
| Tests passed first time | 16 |
| Tests passed only after Tirion fixed code | 8 |
| Tirion runs | 8 |
| Tirion fixes that worked | 8 |
| Tirion fixes that failed | 0 |
| SonarQube gates passed | 24 |
| Gates failed first, then fixed by Tirion | 0 |
| SonarQube gates failed | 0 |
| Minutes of upgrade work (includes waiting for SonarQube) | 30 |
| Real crashes | 0 |
| Pull-the-plug drills | 1 |
| Clean stops | 0 |

## ⏯️ Interruptions

- 🔌 Pull-the-plug drill at 16:16 (SIGKILL to the crew's process group 1046347 after 140 min). Back at 16:17 after 1 min.

## 📦 Upgrades

| Package | From → to | Bump | Tests | Tirion | SonarQube gate | Outcome | PR |
|---|---|---|---|---|---|---|---|
| **escape-html** | 1.0.2 → 1.0.3 | patch | tests passed | not needed | passed | open, gate passed | [#4](https://github.com/Sarcastic-Soul/nightshift/pull/4) |
| **minimist** | 1.2.5 → 1.2.8 | patch | tests passed | not needed | passed | open, gate passed | [#5](https://github.com/Sarcastic-Soul/nightshift/pull/5) |
| **ms** | 2.1.2 → 2.1.3 | patch | tests passed | not needed | passed | open, gate passed | [#6](https://github.com/Sarcastic-Soul/nightshift/pull/6) |
| **slugify** | 1.6.0 → 1.6.9 | patch | tests passed | not needed | passed | open, gate passed | [#7](https://github.com/Sarcastic-Soul/nightshift/pull/7) |
| **dayjs** | 1.10.4 → 1.11.23 | minor | tests passed | not needed | passed | open, gate passed | [#8](https://github.com/Sarcastic-Soul/nightshift/pull/8) |
| **humanize-duration** | 3.27.0 → 3.36.1 | minor | tests passed | not needed | passed | open, gate passed | [#9](https://github.com/Sarcastic-Soul/nightshift/pull/9) |
| **lodash** | 4.17.20 → 4.18.1 | minor | tests passed | not needed | passed | open, gate passed | [#10](https://github.com/Sarcastic-Soul/nightshift/pull/10) |
| **validator** | 13.7.0 → 13.15.35 | minor | tests passed | not needed | passed | open, gate passed | [#11](https://github.com/Sarcastic-Soul/nightshift/pull/11) |
| **chalk** | 4.1.2 → 6.0.1 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#12](https://github.com/Sarcastic-Soul/nightshift/pull/12) |
| **commander** | 6.2.1 → 15.1.0 | major | tests passed | not needed | passed | open, gate passed | [#13](https://github.com/Sarcastic-Soul/nightshift/pull/13) |
| **cron-parser** | 4.9.0 → 5.10.7 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#14](https://github.com/Sarcastic-Soul/nightshift/pull/14) |
| **csv-stringify** | 5.6.5 → 6.9.0 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#15](https://github.com/Sarcastic-Soul/nightshift/pull/15) |
| **date-fns** | 2.30.0 → 4.4.0 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#16](https://github.com/Sarcastic-Soul/nightshift/pull/16) |
| **debug** | 3.2.7 → 4.4.3 | major | tests passed | not needed | passed | open, gate passed | [#17](https://github.com/Sarcastic-Soul/nightshift/pull/17) |
| **cron-parser** | 4.9.0 → 5.11.0 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#18](https://github.com/Sarcastic-Soul/nightshift/pull/18) |
| **dotenv** | 8.6.0 → 18.0.10 | major | tests passed | not needed | passed | open, gate passed | [#19](https://github.com/Sarcastic-Soul/nightshift/pull/19) |
| **js-yaml** | 3.14.1 → 5.6.1 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#20](https://github.com/Sarcastic-Soul/nightshift/pull/20) |
| **marked** | 4.3.0 → 18.4.2 | major | tests passed | not needed | passed | open, gate passed | [#21](https://github.com/Sarcastic-Soul/nightshift/pull/21) |
| **nanoid** | 3.3.4 → 6.0.2 | major | tests passed | not needed | passed | open, gate passed | [#22](https://github.com/Sarcastic-Soul/nightshift/pull/22) |
| **pluralize** | 7.0.0 → 8.0.0 | major | tests passed | not needed | passed | open, gate passed | [#23](https://github.com/Sarcastic-Soul/nightshift/pull/23) |
| **pretty-ms** | 7.0.1 → 10.0.0 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#24](https://github.com/Sarcastic-Soul/nightshift/pull/24) |
| **semver** | 6.3.0 → 7.8.6 | major | tests passed | not needed | passed | open, gate passed | [#25](https://github.com/Sarcastic-Soul/nightshift/pull/25) |
| **uuid** | 8.3.2 → 14.0.3 | major | tests passed | not needed | passed | open, gate passed | [#26](https://github.com/Sarcastic-Soul/nightshift/pull/26) |
| **zod** | 3.22.4 → 4.6.7 | major | tests passed | fixed the tests (1 try) | passed | open, gate passed | [#27](https://github.com/Sarcastic-Soul/nightshift/pull/27) |

## 🔧 What broke and how it was fixed

### chalk 4.1.2 → 6.0.1: open, gate passed

- **What broke:** `✖ list renders stored reminders (1.92889ms) | ✖ render lists reminders soonest first (0.999681ms) | ✖ failing tests: | TypeError [Error]: chalk.bold is not a function`
- **What Tirion changed:** for the tests: `sample-app/src/index.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #12 open, the SonarQube gate passed; tests passed

### cron-parser 4.9.0 → 5.10.7: open, gate passed

- **What broke:** `actual: { ok: false, errors: [ 'schedule: Schedule must be a cron expression' ] }, | expected: { ok: true, value: { title: 'Deploy', delay: '2h', owner: 'ops@example.com', schedule: '0 9 * * 1-5' } }, | ✖ validateReminder lists zod errors …`
- **What Tirion changed:** for the tests: `sample-app/src/schedule.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #14 open, the SonarQube gate passed; tests passed

### csv-stringify 5.6.5 → 6.9.0: open, gate passed

- **What broke:** `Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath './lib/sync' is not defined by "exports" in /home/anish-kumar/Code/Hackathons/wemakedevs/nightshift/.work/target/sample-app/node_modules/csv-stringify/package.json | ✖ test/cli.test.js…`
- **What Tirion changed:** for the tests: `sample-app/src/export.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #15 open, the SonarQube gate passed; tests passed

### date-fns 2.30.0 → 4.4.0: open, gate passed

- **What broke:** `TypeError [Error]: addMilliseconds is not a function | ✖ summary: picks the soonest (0.998116ms) | ✖ summary when everything is overdue: later now (0.916864ms) | ✖ createReminder works out the due time and label (3.631047ms)`
- **What Tirion changed:** for the tests: `sample-app/src/reminders.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #16 open, the SonarQube gate passed; tests passed

### cron-parser 4.9.0 → 5.11.0: open, gate passed

- **What broke:** `actual: { ok: false, errors: [ 'schedule: Schedule must be a cron expression' ] }, | expected: { ok: true, value: { title: 'Deploy', delay: '2h', owner: 'ops@example.com', schedule: '0 9 * * 1-5' } }, | ✖ validateReminder lists zod errors …`
- **What Tirion changed:** for the tests: `sample-app/src/schedule.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #18 open, the SonarQube gate passed; tests passed

### js-yaml 3.14.1 → 5.6.1: open, gate passed

- **What broke:** `expected: /Unsupported configVersion/, | ✖ loadConfig rejects: a non-semver configVersion (0.938031ms) | AssertionError [ERR_ASSERTION]: The input did not match the regular expression /Unsupported configVersion/. Input: | 'TypeError: yaml.…`
- **What Tirion changed:** for the tests: `sample-app/src/config.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #20 open, the SonarQube gate passed; tests passed

### pretty-ms 7.0.1 → 10.0.0: open, gate passed

- **What broke:** `✖ failing tests: | ✖ formatDuration (pretty-ms, compact): seconds (4.570562ms) | TypeError [Error]: prettyMs is not a function | ✖ formatDuration (pretty-ms, compact): minutes (0.422699ms)`
- **What Tirion changed:** for the tests: `sample-app/src/format.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #24 open, the SonarQube gate passed; tests passed

### zod 3.22.4 → 4.6.7: open, gate passed

- **What broke:** `expected: /Invalid reminder: owner: Owner must be an email address/, | ✖ validateReminder lists zod errors as path: message: empty title (1.996413ms) | TypeError [Error]: Cannot read properties of undefined (reading 'map') | ✖ validateRemi…`
- **What Tirion changed:** for the tests: `sample-app/src/validate.js`
- **Attempts:** 1 for the tests, 0 for SonarQube
- **Result:** pull request #27 open, the SonarQube gate passed; tests passed

## 🕰️ The night, hour by hour

### 13:00

- 13:56 🌙 Shift: night shift night-2026-12-20-08-26 clocks in for 6.5 h (until 20:26); model tirion; target git@github.com:Sarcastic-Soul/nightshift.git samp…
- 13:57 🔁 cycle 1: 2 upgrades, both PRs green

### 14:00

- 14:26 🔁 cycle 2: 2 upgrades, both PRs green
- 14:57 🔁 cycle 3: 2 upgrades, both PRs green

### 15:00

- 15:27 🔁 cycle 4: 2 upgrades, both PRs green
- 15:57 🤝 Upgrader: tests broke on chalk@6.0.1; handing the fix to Tirion
- 15:57 🔧 Tirion: attempt 1/2 for chalk@6.0.1: finished
- _… 5 routine events left out this hour_

### 16:00

- 16:16 🔌 Shift: pulling the plug on purpose: SIGKILL to the crew's process group 1046347 after 140 min
- 16:17 🔌 Shift: back up after the drill, restarting from the journal
- 16:47 🤝 Upgrader: tests broke on cron-parser@5.10.7; handing the fix to Tirion
- 16:47 🔧 Tirion: attempt 1/2 for cron-parser@5.10.7: finished
- 16:48 🤝 Upgrader: tests broke on csv-stringify@6.9.0; handing the fix to Tirion
- 16:49 🔧 Tirion: attempt 1/2 for csv-stringify@6.9.0: finished
- _… 5 routine events left out this hour_

### 17:00

- 17:17 🤝 Upgrader: tests broke on date-fns@4.4.0; handing the fix to Tirion
- 17:17 🔧 Tirion: attempt 1/2 for date-fns@4.4.0: finished
- 17:47 🤝 Upgrader: tests broke on cron-parser@5.11.0; handing the fix to Tirion
- 17:47 🔧 Tirion: attempt 1/2 for cron-parser@5.11.0: finished
- _… 10 routine events left out this hour_

### 18:00

- 18:17 🤝 Upgrader: tests broke on js-yaml@5.6.1; handing the fix to Tirion
- 18:18 🔧 Tirion: attempt 1/2 for js-yaml@5.6.1: finished
- 18:47 🔁 cycle 10: 2 upgrades, both PRs green
- _… 5 routine events left out this hour_

### 19:00

- 19:17 🤝 Upgrader: tests broke on pretty-ms@10.0.0; handing the fix to Tirion
- 19:17 🔧 Tirion: attempt 1/2 for pretty-ms@10.0.0: finished
- 19:48 🤝 Upgrader: tests broke on zod@4.6.7; handing the fix to Tirion
- 19:49 🔧 Tirion: attempt 1/2 for zod@4.6.7: finished
- _… 10 routine events left out this hour_

### 20:00

- 20:26 ☀️ Shift: shift over after 6.50 h

---

📜 Everything above comes from this run's logs, in the same folder: [night.log](night.log) · [events.jsonl](events.jsonl) · [journal.jsonl](journal.jsonl) · [supervisor.log](supervisor.log) (written when the shift runs under `scripts/night.sh`).
