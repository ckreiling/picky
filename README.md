# Picky

Picky is one agent that helps you dig for vinyl. It fills a crate with real records and says why each one is there. You listen, like or pass, and the next records follow from that. It runs as one service on a [Sprite](https://sprites.dev) or any machine with Bun.

## Start it

You need Git and [mise](https://mise.jdx.dev), which installs the rest of the toolchain.

```sh
git clone https://github.com/ckreiling/picky.git
cd picky
mise install
bun install
bun start
```

Open <http://localhost:8080>. By default Picky runs in **fixture** mode: the records are invented, the agent follows a script, and nothing leaves your machine. For real records, use [live mode](#live-mode).

Stop the service with Ctrl+C. Your votes, taste and crate are still there next time.

Use `localhost`, not `127.0.0.1`: YouTube refuses to play some videos on a page whose address is a bare number.

## Dig

- **Vote.** Swipe, use the buttons, or press the left and right arrow keys. Undo (or `U`) takes back the latest vote, and any pick that relied on it.
- **Not now.** Puts a record at the back of the crate without judging it. `N` does the same.
- **Listen.** The button above the votes says how many videos Discogs lists for the release. It plays them on the page, one after the other. The arrow keys, `U` and `N` work while it plays, and Escape brings the sleeve back. Picky skips a video that is gone or not allowed outside YouTube. When YouTube holds videos back or does not answer, Picky says so and offers "Try again" and a link.
- **Go down a rabbit hole.** Under each note are the players and the label worth following, with the records you liked that they are also on. "Follow" digs for more of them, and the top of the crate says for each one whether this record is on it and how many are waiting.
- **Follow any thread.** The tags on a record, and the Taste page, let you ask for more or less of a style, an artist, a label, a player, or a place and time, or pause it. You can also explore around a style.
- **Tune the dig.** Say where to look in plain words, such as "Italian soundtracks from the 70s, no disco". Picky shows what it understood, whether the record on top fits, and what waits that does. "Undo" puts back what you had before.
- **See all matches.** "See 8 matches" in the panel opens them as a wall of covers, grouped by how much is known about them. Press one to bring it up. The record that was on top goes to the back without a vote, and "Go back to it" brings it up again. The covers keep their places while a dig finds more; "Show 3 more just found" adds those.
- **Ask for a mood.** "Warm spiritual jazz, late at night" has one fact in it, the style, and two moods. No catalog says how a record feels, so Picky keeps the two apart. "This record fits" goes by facts alone. Next to it stands "Mood: a guess", when a search by meaning or at least two tags speak for it, or "Mood: unknown". The note says which it was. A word in the title is a hint at most, and never makes the mood a guess.
- **Change your mind.** The Taste page starts with everything you asked for: your direction, and each thread you follow, explore, turned down or paused, with what it does. Each can be changed or stopped there, and undone. Earlier directions are kept, so you can go back to one.
- **Skip what you own.** Give the Taste page your Discogs collection export, a CSV file. The whole file goes from your browser to your Picky service, which keeps only the artist, title, label and release id of each record. Picky does not ask Discogs for your collection.

The bar at the top has one tick for each record: your last votes, this one, and those that wait. The high, coloured ones ahead are what you tuned to, hollow when a guess is part of it. The lower brown ones are on a thread you follow. The bar grows when a dig adds some.

The record you are looking at never changes under you. Votes and tuning change the ones behind it. If it does not fit what you just asked for, "Skip to it" takes you to one that does and keeps this one for later. If it fits but its mood is unknown, "Try it" takes you to one with a guess. On a phone the buttons at the bottom stay in reach wherever you are on the page, and name the record they are for.

Picky looks for more records by itself after your first like, and whenever fewer than 6 are waiting. It has never heard any of them: its reasons come from the catalog, such as shared players, labels, styles and dates.

## The command line

`bun start` builds the web app and starts the service. Every other command calls that running service.

```sh
bun run picky crate                     # the next record
bun run picky dig                       # look for more records now
bun run picky steer "Brazilian jazz"    # say where to look next
bun run picky taste                     # what Picky thinks you like
bun run picky likes
bun run picky collection export.csv     # skip the records you own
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

Digging needs only the Discogs connector, and no paid model. To start it for yourself:

1. Connect Discogs to the Sprite that Picky runs on.
2. Put your settings in `~/.config/picky/config.json`, outside this repository. `{ "mode": "live" }` is enough to begin with. Leave `allowPaidInference` out, and nothing can cost money.
3. Run `bun run picky doctor --live`. It makes a few free, read-only requests and prints a line for each connector. Discovery needs only the Discogs line to say `ok`. OpenCode is for the agent, so without it that line says `FAIL` and the command ends with an error, and digging works all the same. Pinecone is only searched once a catalog is set.
4. Run `bun start`. With the mode in the config file it needs no flag. `bun start --mode live` does the same without a config file.
5. Open <http://localhost:8080>. If the Sprite is not the machine in front of you, forward port 8080 to that machine and use the same address, instead of making Picky public. The first records come up within seconds, and the crate fills up behind them.

Live mode keeps its own votes and taste, apart from those of fixture mode. If the service stops, the page says so, keeps the record on screen and goes on by itself when the service is back.

| Connector        | Used for                       | How Picky finds it                                |
| ---------------- | ------------------------------ | ------------------------------------------------- |
| Discogs          | Release search and lookups     | Any connector whose host is `api.discogs.com`     |
| Pinecone         | Search by meaning, optional    | The Pinecone connector, plus the catalog settings |
| OpenCode Go      | The agent, on a subscription   | A Custom API connector for `https://opencode.ai`  |
| OpenCode Console | The agent, billed to a balance | The OpenCode Console connector                    |

In live mode the agent stays off until you allow paid inference: with `--allow-paid-inference`, with `PICKY_ALLOW_PAID_INFERENCE=true`, or with `"allowPaidInference": true` in the config file. The last two apply every time you start Picky.

The agent uses the Go connector when there is one, and the Console connector otherwise. If the Go connector is there but fails, Picky reports that and does not move the cost to your balance.

Check the connectors before you rely on them:

```sh
bun run picky doctor --live   # free, read-only requests
bun run picky doctor --paid   # one small paid request to the model
```

### Search by meaning

Discogs finds records by fact: a style, a country, a year, a label, a player. With a Pinecone catalog of releases, Picky also finds records whose description is close to your words or to a record you liked, and reaches less obvious ones.

1. Connect Pinecone to the Sprite.
2. Set `catalogIndex` in the config file, or `PICKY_CATALOG_INDEX`. Set `catalogNamespace` too if the records are not in the index's default namespace.
3. Run `bun run picky doctor --live`. It searches the catalog as a dig does, and fails if Discogs had to stand in.
4. Restart Picky. The log says whether it searches by meaning.

To see it work, tune the dig to something no tag says, such as "warm spiritual jazz, late at night". The records found by meaning come first, the wall of matches has them in a group of their own, and "Why this record" says how each was found. Without a catalog, moods are guessed from tags alone, and the wall says so. If Pinecone fails, Discogs stands in and the line about the last dig, at the bottom of the crate, says why.

Each document in the index stands for one Discogs release and has a `description` that Pinecone embeds. [`pinecone.ts`](packages/connectors/src/pinecone.ts) has the other fields.

## Run it as a Sprite service

```sh
bun install && bun run build
sprite-env services create picky --http-port 8080 -- \
  /bin/sh -lc 'cd /path/to/picky && exec bun run picky serve'
```

**Picky has no login of its own.** Anyone who can reach it can vote and use the agent. Keep the Sprite's URL private, and keep the default `127.0.0.1` address unless something in front of Picky decides who gets in.

Votes and the agent's conversation are SQLite files in `~/.local/share/picky`, with a separate folder for each mode. One service at a time can use a folder; a second one refuses to start.

## Limits

- **Picky digs only while the service runs**, and only when the crate runs low, you ask, or you change your taste. There is no nightly dig.
- **Tuning understands styles, genres, places, years, common words for a mood, and words to leave out.** It uses lists of words, not a model. It looks for anything else as a name or plain text, and tells you so. A comma separates: "dub, jazz" is two things. With a style and a name in one request, such as “dub by” someone, it looks for the style. A request with only styles, places and years is never taken for a title.
- **A mood is a guess.** Picky has not heard the record. It goes by how close the catalog's description is to your words, or by at least two tags that lean that way. "Blue Night" can be a loud record, so a word in the title only decides between records that are otherwise alike. When you ask for a mood and nothing else, such a record is listed as one that may fit.
- **The live agent has had one short test.** The model answered a greeting through OpenCode Go. Its use of Picky's tools is tested only offline.
- **YouTube decides what plays.** From some networks, such as a server's, it asks for a sign-in that an embedded player cannot give. Picky can only tell you and link to the video.
- **Players, artists and labels are told apart by their Discogs id.** Your collection export and records from older versions only have names, so there two of one name count as one.
- **Discogs allows 60 requests a minute** for the whole account. Picky uses at most 54, and fewer when Discogs counted requests by something else. If Discogs still refuses, the dig ends early, says so and says when it tries again. What you asked for comes first; filling up the crate behind it can take a minute.
- **Years and countries are those of the release.** Discogs says when and where this edition came out, which can be later than the album and is not always where the artist is from.
- **There are no sandboxed tools yet.** [The architecture](docs/architecture.md#where-the-next-parts-go) says where they fit.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [docs/architecture.md](docs/architecture.md) for how the code fits together.
