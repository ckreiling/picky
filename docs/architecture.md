# Architecture

Picky is one Bun process. It serves the web app, an RPC endpoint and a small JSON API, owns two SQLite files, and runs one persistent agent. The code is TypeScript on [Effect](https://effect.website) v4, including the web app, which uses the `effect/ui` framework.

## One capability, every surface

A capability is something Picky can do, such as `openCrate` or `castVote`. It is defined once and reached in several ways:

```
packages/contracts   name, input, output, failure, allowed surfaces
        │
packages/core        one handler
        │
        ├── RPC      apps/web and the picky commands
        ├── HTTP     /api/status, /api/crate
        └── agent    a tool for the model
```

Each contract lists the surfaces that may use it. Putting it on another one does not compile. That is why the agent cannot vote: `castVote` does not list `agent`.

To add a capability:

1. Define its contract in `packages/contracts/src/capabilities.ts`.
2. Write its handler in `packages/core/src/capabilities.ts`.
3. Add it to the surfaces it allows: `rpc.ts` or `http.ts` in contracts, the tools in `packages/agent/src/agent.ts`, or a command in `apps/picky/src/cli.ts`.

## Packages

| Package               | Holds                                                  | May import         |
| --------------------- | ------------------------------------------------------ | ------------------ |
| `packages/contracts`  | Schemas, typed failures, the RPC and HTTP definitions  | nothing            |
| `packages/core`       | Handlers, ports and the fixture records                | contracts          |
| `packages/storage`    | The crate database, its migrations and the folder lock | contracts, core    |
| `packages/connectors` | Discogs, Pinecone and OpenCode through the Sprite      | contracts, core    |
| `packages/agent`      | The Pi Durable agent, its tools and its models         | contracts, core    |
| `apps/web`            | The browser app                                        | contracts          |
| `apps/picky`          | The `picky` command, which puts everything together    | everything but web |

`tools/fence/boundaries.ts` holds this table as data, with the third-party packages each one may use, and the linter enforces it. A port is an interface in `packages/core/src/ports.ts`; storage, connectors and the agent each implement one.

SDKs, promises and raw IO stay at the edges: `packages/storage`, `packages/connectors`, `packages/agent` and `apps/picky`.

## The service

`layerService` in `apps/picky/src/service.ts` is the whole service as one Effect layer. It starts in this order and stops in reverse:

1. Hold the data folder. The lock is an open SQLite transaction, so the operating system frees it if the process dies.
2. Open the crate database and run its migrations.
3. Open the agent and its conversation.
4. Listen for requests.

Only this process opens the databases. Every command except `serve` and `doctor` calls it over RPC.

The mode is chosen once, in `layerMode`. Fixture mode provides invented records and a scripted model. Live mode provides the connectors. Nothing else asks which mode it is, and each has its own data folder.

## Votes

Votes are kept in order and never deleted. Undo marks the latest vote as retracted, and only the latest can be undone. A unique index allows one active vote for each album, so a retried request cannot count twice. Pressings of the same album share a key, which comes from the Discogs master when there is one.

Migrations in `packages/storage/src/migrations.ts` are append only.

## The agent

The agent is one [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) conversation, stored in `agent.sqlite`. It has three tools, all read-only: the crate, catalog search and release lookup.

- It handles one request at a time and refuses a second.
- A request has at most 6 model turns and 150 seconds. If the caller leaves, the run stops.
- A run left over from a crash is dropped at the next start, so starting Picky never starts paid work.
- A long conversation is summarized only while it answers a question, never in the background.
- When a request fails, the log has its HTTP status but not what the provider wrote, which could repeat the conversation.
- Tool results go to the model as data. Its instructions say not to follow text inside them.

`AgentModel` is the seam for models. There are two: the script for fixture mode, and DeepSeek V4.1 Flash through OpenCode.

## Connectors

`ConnectorGateway` asks the Sprite which connectors it has and picks one by the host or provider it reaches. Connector URLs contain an id, so they are kept as redacted values, are never written to the repository and are removed from logs.

Discovery is kept for a minute. A connector that seems to be missing is looked up again first, so a new Go connector is used at once.

Every request has a time limit, at most two retries and no redirects, and only failures that may pass are retried. Paid requests are handled by the agent library, with at most one retry. No request carries an `Authorization` header from Picky.

Only public catalog data is read: single releases from Discogs and metadata search in Pinecone. Search text goes to Pinecone, and in live mode your messages to the agent go to OpenCode.

## The web app

The page talks to the service only through the RPC client in `apps/web/src/services/api.ts`. Queries read, commands write, and each command names the queries it makes stale. The service sends a strict content security policy and refuses requests that another website makes.

## Where the next parts go

**Scheduled digs.** A dig finds records and calls `CrateStore.stock`, which skips albums that are already there. Make it a scoped fiber in its own layer, provided by `layerMode`, so it stops with the service. Give it a budget before it may use a paid model.

**Sandboxed tools.** Add a port in `packages/core` for running a bounded task, implement it in a new package, and expose it as a capability that lists only `agent`. Tools that write need a request id, because the agent can run a tool again after a crash.
