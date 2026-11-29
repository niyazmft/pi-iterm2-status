# Contributing

`main` is protected by a ruleset (`Production Safeguard`), so changes cannot be
pushed to it directly. The workflow is short:

1. Branch off `main` and commit there.
2. Push the branch and open a pull request.
3. Wait for the `test` check — typecheck plus the unit suite. It must pass, and the
   branch must be up to date with `main` before merging.
4. **Squash**-merge. Merge commits are blocked by the required-linear-history rule;
   so are force-pushes, branch deletion and bypassing the check.

## Locally

```bash
npm install
npm run typecheck
npm test              # unit tests, no iTerm2 needed
npm run verify        # live harness: needs iTerm2 with the Python API, run inside it
```

Development needs Node 22.18+, because the tests are TypeScript run directly by
`node --test` through built-in type stripping. The published package itself runs on
Node 20.

## Changing behaviour

The reasoning behind the three status layers, and the iTerm2 behaviour that shaped it,
is written down in [docs/setup.md](docs/setup.md). Most decisions there were measured
rather than assumed, including the state palette and the hook event names — read it
before changing how status is reported, and record the measurement when you do.

Adding an entry to [CHANGELOG.md](CHANGELOG.md) under the version you are working on is
expected. Pi shows package changelogs to users after an update.
