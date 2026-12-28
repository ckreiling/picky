# Picky

Picky is one agent that helps you dig for vinyl. It puts records in a crate, you like or pass on each one, and it keeps what you decided. It runs as one service on a [Sprite](https://sprites.dev) or any machine with Bun.

This is the foundation, not the finished product. [What is not built yet](#what-is-not-built-yet) lists what is missing.

## Start it

You need Git and [mise](https://mise.jdx.dev), which installs the rest of the toolchain.

```sh
git clone https://github.com/ckreiling/picky.git
cd picky
mise install
bun install
bun start
```

Open <http://127.0.0.1:8080>. Use the buttons, or the left and right arrow keys, to vote. Stop the service with Ctrl+C; your votes are still there next time.

By default Picky runs in **fixture** mode: the records are invented, the agent follows a script, and nothing leaves your machine.

## The command line

`bun start` builds the web app and starts the service. Every other command calls that running service.

```sh
bun run picky crate                     # the next record
bun run picky search "French ambient"
bun run picky release 3
bun run picky ask "What is next?"
bun run picky health                    # exits with 1 when the service is not well
bun run picky doctor                    # checks this machine, offline
bun run picky --help
```

Add `--json` for output that scripts can read. `picky serve --help` lists every setting.

## Settings

A setting comes from the first of these that has it:

1. a flag, such as `--port 9000`
2. an environment variable, such as `PICKY_PORT=9000`
3. the config file
4. the default

The config file is `~/.config/picky/config.json`. Set `PICKY_CONFIG` to use another path. Every key is optional, and an unknown key is an error.

```json
{
  "host": "127.0.0.1",
  "port": 8080,
  "mode": "live",
  "dataDir": "/home/you/.local/share/picky",
  "allowPaidInference": false,
  "catalogIndex": "your-pinecone-index",
  "catalogNamespace": "your-namespace"
}
```

This repository is public. Keep your config file outside it. Picky does not read `.env` files and has no setting for a credential.

## Live mode

`bun start --mode live` uses real services through the Sprite's connectors. The Sprite attaches every credential, so Picky never sees one. Picky asks the Sprite which connectors it has each time it needs one.

| Connector        | Used for                       | How Picky finds it                                    |
| ---------------- | ------------------------------ | ----------------------------------------------------- |
| Discogs          | Public release lookups         | Any connector whose host is `api.discogs.com`         |
| Pinecone         | Catalog search                 | The Pinecone connector, plus the two catalog settings |
| OpenCode Go      | The agent, on a subscription   | A Custom API connector for `https://opencode.ai`      |
| OpenCode Console | The agent, billed to a balance | The OpenCode Console connector                        |

In live mode the agent stays off until you allow paid inference: with `--allow-paid-inference`, with `PICKY_ALLOW_PAID_INFERENCE=true`, or with `"allowPaidInference": true` in the config file. The last two apply every time you start Picky.

The agent uses the Go connector when there is one, and the Console connector otherwise. If the Go connector is there but fails, Picky reports that and does not move the cost to your balance.

Check the connectors before you rely on them:

```sh
bun run picky doctor --live   # free, read-only requests to each connector
bun run picky doctor --paid   # one small paid request to the model
```

## Run it as a Sprite service

```sh
bun install && bun run build
sprite-env services create picky --http-port 8080 -- \
  /bin/sh -lc 'cd /path/to/picky && exec bun run picky serve'
```

**Picky has no login of its own.** Anyone who can reach it can vote and use the agent. Keep the Sprite's URL private, and keep the default `127.0.0.1` address unless something in front of Picky decides who gets in.

Votes and the agent's conversation are SQLite files in `~/.local/share/picky`, with a separate folder for each mode. One service at a time can use a folder; a second one refuses to start.

## What is not built yet

- **The live crate is empty.** Nothing fills it yet, so live mode offers search, lookup and the agent. Fixture mode has six invented records.
- **The live agent has had one short test.** The model answered a greeting through OpenCode Go. Its use of Picky's tools is tested only offline.
- **There are no scheduled digs and no sandboxed tools.** [The architecture](docs/architecture.md#where-the-next-parts-go) says where they fit.
- **There is no music playback**, and Picky never reads your Discogs collection.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [docs/architecture.md](docs/architecture.md) for how the code fits together.
