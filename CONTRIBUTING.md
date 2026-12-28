# Contributing

## Set up

```sh
mise install    # bun, lefthook, actionlint and gitleaks, at pinned versions
bun install     # packages, and the Git hooks
bun run check
```

## Work

```sh
bun start                  # build, then serve on port 8080
bun run dev:web            # Vite with reloading; needs a service on port 8080
bun run test               # all tests, offline
bun run test packages/core # one package
bun run format             # fix formatting
bun run check              # everything CI checks in the code
```

`bun run check` runs the formatter, linter, type checker, build and tests. It needs no network, connector or credential.

- **Commit hook:** checks the format and lint of staged files, and scans them for secrets.
- **Push hook:** runs `bun run check`.
- **CI:** runs `bun run check`, lints the workflows and scans the history for secrets.

## Rules

- **Keep private values out.** The repository is public. Connector ids, index names and personal data belong in your config file.
- **Keep tests offline.** Use invented records. No test may call a connector or a model.
- **Expected failures are typed.** Define them in `packages/contracts/src/failures.ts` with a message that a person can act on.
- **Imports follow the table** in [docs/architecture.md](docs/architecture.md#packages). If a change needs a new row or entry, change the table and `tools/fence/boundaries.ts` together.
- **Do not turn a rule off to get past it.** Fix the code, or change the rule for everyone and say why.
- **Never edit a released migration.** Add another one.

## Pull requests

Branch from `main`, keep the change to one subject, and say how you checked it. CI has to pass.
