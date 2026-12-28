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
| `packages/core`       | Handlers, ports, the digger and the fixture records    | contracts          |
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
3. Start the digger.
4. Open the agent and its conversation.
5. Listen for requests.

Only this process opens the databases. Every command except `serve` and `doctor` calls it over RPC.

The mode is chosen once, in `layerMode`. Fixture mode provides invented records and a scripted model. Live mode provides the connectors. Nothing else asks which mode it is, and each has its own data folder.

## Votes

Votes are kept in order and never deleted. Undo marks the latest vote as retracted, and only the latest can be undone. A unique index allows one active vote for each album, so a retried request cannot count twice. Pressings of the same album share a key, which comes from the Discogs master when there is one.

Migrations in `packages/storage/src/migrations.ts` are append only.

## Digging

A dig is a plan, some searches, some lookups and a sort. It uses no model. `packages/core/src` has one file for each step:

| File             | Does                                                                               |
| ---------------- | ---------------------------------------------------------------------------------- |
| `threads.ts`     | Splits a release into threads: styles, artists, labels, players, a place and time  |
| `taste.ts`       | Scores each thread from likes, passes, what the listener said and what they own    |
| `direction.ts`   | Turns plain words into styles, genres, places, years, moods and words to leave out |
| `mood.ts`        | Knows words for a mood, and guesses from a title and tags whether a record has it  |
| `plan.ts`        | Picks the searches: what was asked, close to a like, a shared player, a side step  |
| `crate-order.ts` | Chooses which finds to look up, and sorts the waiting records                      |
| `notes.ts`       | Writes why a record is there, only from facts in the catalog, with the evidence    |
| `digger.ts`      | Runs digs one at a time in a scoped fiber, so they stop with the service           |

These rules hold:

- **The front record stays.** Votes, digs and changes of taste sort only the records behind it. The listener can put it at the back without a vote; such a record stays last whatever is asked next, and does not count when Picky decides whether the crate runs low.
- **A note says what is true now.** Sorting the crate writes the notes of the waiting records again, so a record from the first dig that fits a new direction says so, and stops saying so once the direction is cleared. The front record's note changes only when it is about something the listener asked for, or should be. `origin` keeps how each record was found. Notes that the agent wrote are kept as they are.
- **Variety comes before more of the same.** A shared musician or label counts for more than a shared style. A record by a leader the listener already has counts for less, one dig adds at most one of those, and a search for a musician skips that leader's own records in any spelling.
- **What was asked comes first.** A dig searches for the direction, then for followed threads that have fewer than two waiting, then for the rest. Each thread that was just followed is looked for by itself, so an older one cannot take its places, and it stays due until its own search has worked. It is as urgent as the direction, and goes first when that has answers. Two kinds of music in one direction, such as "dub, jazz", get a search each. It searches three followed threads: the newest one always, and the others in turn. Only when more were followed since the last dig does it search more, namely each of those. With a direction the rest only fills up a crate that has room, or answers a new like.
- **Nothing waits for the slowest search.** The searches for one part run at once, and lookups start as soon as the first one answers. Each find goes in the crate as it comes. When there are enough, searches that still run are given up. A search for the very name goes first for a second, and then keeps up to half of the places until it answers. What fits by its facts always has two, also when the search by meaning answers first. `makeChooser` takes turns between searches, and with a mood three places, each with two lookups, are kept for the search by meaning, which is slower than Discogs. A record that both found keeps that in `origin.meantFor`, so it counts as found by meaning whichever came first. A record that was turned away because nothing spoke for its mood is taken after all when that search does.
- **Facts and guesses stay apart.** `Judgement.matchOf` says how a record answers the direction: `facts` are in the catalog, `found` is the search that led to it when there are no facts, and `mood` has what there is to go by for the mood, or is `null` when none was asked for. Each `MoodHint` says where it comes from: a search by meaning, tags, or a word in the title. `isMoodGuessed` is false for a title alone, so the note, the panel and the wall of matches all call that mood unknown, and in the order it only breaks a tie. Every style, place and year in the direction has to be right, whatever search found the record. Only when the catalog does not know a place or year, and a search by meaning compared the other words of the direction, may it count, as a guess. A search by facts leaves those words out. A guess takes two tags that lean that way or a find by meaning, and one tag counts once for all the moods. The note says the source once and does not repeat the request, which the panel shows and the evidence has.
- **A direction keeps enough answers.** A dig aims for eight that wait and Picky digs again below three, unless every search for it worked and found none. When one failed, or another stood in for it, and there are still too few, Picky tries again later. The same holds for a thread that was just followed. After a dig, and when votes end a direction, finds for an earlier one leave the crate once six others wait, and the dig makes up for them. A crate over 24 lets go of what fits nothing first, and last of the only two on a followed thread.
- **Artists and labels go by id when it is known.** Two of them can have one name. Search results, collections and records stored by older versions only have names, so those are matched by name, and `settleStances` gives an older choice its id once a liked record shows which one was meant.
- **Every pick keeps its origin.** Undoing a like takes out the waiting picks whose note relies on it, in the same transaction. A record that ever had a vote is hidden instead of deleted.
- **A dig has a budget.** It makes at most 22 release lookups, four at a time. `pace.ts` keeps all requests to Discogs, retries included, to 54 in any minute, less what Discogs says that others on the account sent. Nobody says when those were, so they count until a later answer has a lower number, or for a whole minute. Of requests under way together the highest number counts, because they can arrive in any order. What the listener just asked for does not sit that out, and only that: every five seconds it may send one request past the 54, at most five in a minute, to see whether the others stopped. A refusal is not tried again at once unless Discogs says that it is short, because refused requests count too. Answers are cached: a release for an hour, a page of search results for ten minutes. With a direction, all that comes after it runs with `InBackground` set to an `Errand`, two latches that can open while it runs. Without one, that is all but the followed threads. It leaves 24 of those 54 free, or 12 when someone looks forward to it, because they liked something or have nothing left to judge. Only a dig that was asked for as such may use them all. So the next tune or follow finds something in seconds, even right after a big dig. In a full crate a like gets a small dig, for three records, also with a direction that has three answers.
- **A dig never adds what the listener just ruled out.** An undo, a stance, a direction or an import goes through `Digger.retune`. The running dig is cut short, adds nothing more and starts over with the new taste. Votes go through `Digger.follow`, so none lands in the middle of such a change.
- **A dig that is due is not forgotten.** What is left to do is kept as state, so a caller who leaves or a failure cannot lose it. Each new like gets one dig as long as nothing in the crate follows from a like.
- **A failing catalog is left alone.** Picky waits 20 seconds, then longer each time, up to 30 minutes. Changes of taste sort the crate at once and dig after the wait. Only "Dig now" and `picky dig` skip it. A dig that found nothing new waits 5 minutes first, and a change of taste ends that wait. The page says when Picky will try again.

`ReleaseCatalog` is the port for finding releases. In live mode Discogs searches by fact and Pinecone, if there is a catalog, by meaning. Each stands in when the other fails, and the dig reports that and does not count the search as done. Every release is looked up in Discogs before it goes in the crate, so only Discogs is required.

`ListenerStore` holds what the listener said: thread stances, the direction and the records they own. Directions are kept after they end, so the listener can go back to one. It is in the same database as the crate.

## The agent

The agent is one [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) conversation, stored in `agent.sqlite`. It has five tools: the crate, catalog search, release lookup, the listener's taste, and one that puts a release in the crate. It cannot vote or change the taste.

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

Only public catalog data is read: search and single releases from Discogs, and metadata search in Pinecone. Search text goes to both, and it can name artists, labels and styles you like. In live mode the agent sends OpenCode your messages and what its tools return, which can include your taste and titles you like or own, but not directions you gave before the current one. Nothing else about you leaves the machine.

## The web app

The page has three routes in the URL's hash: the crate, the likes and the taste. It asks for the crate every second while a dig runs, every 3 seconds after a read that failed, and every 15 seconds otherwise.

`Crate.steering` answers the direction and each followed thread apart, because a record can fit one and not the other. `steering.answers` lists the waiting records that answer the direction, each with its cover, its facts and what there is to go by for the mood. `steering.kept` has those that answer it too but that the listener put at the back. `views/matches.ts` shows both as a wall of covers. The page keeps them as they were when it opened, so a dig never moves a cover under a finger, and a line that is always there offers what is new. `setAside` takes one of them as `next`, which is how the panel and the wall go straight to it, and how "Go back to it" returns to the last one. When that record no longer waits it fails with `SleeveGone` and moves nothing, so the page never lands on another one. `Crate.ahead` has one entry for each waiting record, in order, and the bar at the top draws them. `dig.progress` counts what the running dig did, and says whether it is still after what was asked or only fills up the crate.

"Listen" and the votes are one dock. It stays at the bottom of a phone or a low window, and under the sleeve on a wide one, where it covers the lower part of the picture if the window is not high enough. At the bottom, `Overlay` tells the CSS how high it is, so the end of the page and whatever has the focus stop above it. There it can be far from the sleeve, so it shows the cover and the title of the record it is for. Opening the player does not move the focus: in the choice of videos the arrow keys would no longer vote.

The service answers a change of direction or of a thread with what it replaced, read in the same step, and the page keeps that for Undo. What the page shows can be older than the change before it. `views/changes.ts` numbers the changes, also those from the dialog, so a late answer never takes the place of a newer one.

A change is only announced once the crate it led to is on the page: the commands wait for the refetch with `Command.afterRefetch`. When that read fails or is late, or the command itself failed and may have been carried out all the same, the page is `behind` until a crate arrives that was read after it. A page also starts out like that, because another page may have changed something just before. Until then nothing acts on the record on screen. While a change of taste is on its way, that record can still be judged, because a change never replaces it, but every way to another record is off: its target is from before the change. A new target also takes half a second to accept a press, and gets a new element, so a press meant for the last one never lands on it. The buttons in the dock stay the same for every record, which keeps the focus on them, so the page remembers which record a press began on and ignores one that ends on another. Enter that is held down counts once: a browser would press the button again on every record that comes up.

What the page shows can also be old because of another tab. "Clear" therefore sends the direction it was next to as `replaces`, "Undo" sends the one that its change had led to, and the service answers `DirectionReplaced` when another one took its place, as it does with `SleeveNotCurrent` for a vote. While the service does not answer, nothing leads anywhere either.

The page talks to the service only through the RPC client in `apps/web/src/services/api.ts`. Queries read, commands write, and each command names the queries it makes stale. The service sends a strict content security policy and refuses requests that another website makes.

Videos play in a frame from `youtube-nocookie.com`, which loads only after you press "Listen". Covers come from Discogs' image host. The policy allows no other host.

`ui/player.ts` speaks the message protocol of YouTube's player without loading its script. It tells a dead video, a sign-in that YouTube wants first, and a player that does not answer apart. YouTube reports the second with the same error number as the first, and only the `auth` code in the next message tells them apart.

The fonts are in the bundle, so titles do not depend on the fonts of a machine. `fonts.css` lists one family for each script; a script that is not listed there falls back to the machine. They come in pieces by character, and the browser loads only the pieces it needs. A name that Discogs has in several languages is shown in full, one line for each; `spellingsOf` in contracts splits it.

## Where the next parts go

**Scheduled digs.** The digger already runs in the background, but only when something asks it to. Give it a clock in `digger.ts`, and a budget before it may use a paid model.

**Sandboxed tools.** Add a port in `packages/core` for running a bounded task, implement it in a new package, and expose it as a capability that lists only `agent`. Tools that write need a request id, because the agent can run a tool again after a crash.
