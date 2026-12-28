# Instructions for coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) for commands and rules, and [docs/architecture.md](docs/architecture.md) before you add a package, a capability or a dependency.

- Run `bun run check` before you say a change is finished.
- Use Bun. Do not add Node scripts, another runtime, Docker or a deploy platform.
- Use Effect v4. Its own guide and examples are in `node_modules/effect/ai-docs`; read them instead of relying on what you remember of v3.
- Do not use type casts, `any` or lint suppressions to get past the fence.
- Never run `picky doctor --paid`, or start the service with `--allow-paid-inference`, unless the owner asked for it. Both can cost money.
- Never print, commit or send connector URLs, connector ids, catalog names or anything from the owner's config file.
- Do not add an `Authorization` header to a connector request. The Sprite adds the credential.
- Do not write to Discogs or Pinecone, and do not read the owner's collection.
