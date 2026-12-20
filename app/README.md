# Night Shift crew (`app/`)

The crew itself: a TypeScript program built on Omega that scans the target repo for outdated npm packages, upgrades them, hands broken tests and SonarQube issues to Tirion, opens pull requests and writes the morning report.

- What it does and how to set it up: [`../README.md`](../README.md).
- Working rules and what each file in `src/` does: [`AGENTS.md`](AGENTS.md).
- Settings: [`.env.example`](.env.example) (copy it to `.env`).

```sh
npm ci && npm test   # install, then run the tests (fakes only: no network, GitHub or Tirion)
npm run night        # one shift in the foreground
```
