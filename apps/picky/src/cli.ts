import {
  askAgent,
  CollectionUnreadable,
  digNow,
  DirectionText,
  importCollection,
  listLikes,
  lookUpRelease,
  openCrate,
  readTaste,
  ReleaseId,
  searchCatalog,
  SearchLimit,
  serviceStatus,
  steerDig,
} from "@picky/contracts";
import { Console, type Duration, Effect, FileSystem, Layer, Option } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { SecureRandom } from "effect/crypto";

import { AGENT_DEADLINE, callService, DIG_DEADLINE, type connect } from "./client.ts";
import { doctor } from "./doctor.ts";
import {
  describeCrate,
  describeDig,
  describeDirection,
  describeRelease,
  describeTaste,
  modeNote,
  printJson,
} from "./print.ts";
import { layerService } from "./service.ts";
import {
  type Address,
  addressFlags,
  catalogFlags,
  catalogLocation,
  clientUrl,
  modeDirectory,
  serviceFlags,
} from "./settings.ts";

/** Shows a failure as one sentence instead of a stack trace. */
const readable = <A, E extends { readonly message: string }, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.mapError((cause) =>
      CliError.isCliError(cause) ? cause : new CliError.UserError({ cause, userMessage: cause.message }),
    ),
  );

const json = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON for scripts"),
  Flag.withDefault(false),
);

/** Calls the running service. The service is the only process that opens the databases. */
const withService = <A, E extends { readonly message: string }, R>(
  address: Address,
  use: (client: Effect.Success<ReturnType<typeof connect>>) => Effect.Effect<A, E, R>,
  deadline?: Duration.Input,
) => callService(clientUrl(address), use, deadline).pipe(readable);

const serve = Command.make("serve", serviceFlags, (flags) =>
  Effect.gen(function* () {
    const service = layerService({
      host: flags.host,
      port: flags.port,
      mode: flags.mode,
      allowPaidInference: flags.allowPaidInference,
      catalog: catalogLocation(flags),
      directory: yield* modeDirectory(flags.dataDirectory, flags.mode),
    });
    return yield* Layer.launch(service);
  }).pipe(readable),
).pipe(
  Command.withDescription("Run the service: web app, RPC, JSON API and agent. Stop it with Ctrl+C"),
  Command.withExamples([
    { command: "picky serve", description: "Invented records, offline, on port 8080" },
    {
      command: "picky serve --mode live --no-allow-paid-inference",
      description: "Real connectors, with paid inference off whatever the config file says",
    },
  ]),
);

const crate = Command.make("crate", { ...addressFlags, json }, (flags) =>
  withService(flags, (client) =>
    Effect.gen(function* () {
      const found = yield* client.openCrate({});
      yield* flags.json ? printJson(openCrate.output, found) : Console.log(describeCrate(found));
    }),
  ),
).pipe(Command.withDescription(openCrate.description));

const search = Command.make(
  "search",
  {
    ...addressFlags,
    json,
    query: Argument.String("query").pipe(
      Argument.withDescription("What to look for, in plain words"),
      Argument.withSchema(searchCatalog.input.fields.query),
    ),
    limit: Flag.Int("limit").pipe(
      Flag.withDescription("How many releases to show, from 1 to 20"),
      Flag.withDefault(5),
      Flag.withSchema(SearchLimit),
    ),
  },
  (flags) =>
    withService(flags, (client) =>
      Effect.gen(function* () {
        const found = yield* client.searchCatalog({ query: flags.query, limit: flags.limit });
        if (flags.json) return yield* printJson(searchCatalog.output, found);
        const releases = found.releases.map(describeRelease).join("\n");
        const how =
          found.mode === "live" ? `Searched ${found.byMeaning ? "Pinecone by meaning" : "Discogs"}.\n` : "";
        yield* Console.log(`${modeNote(found.mode)}${how}${releases || "Nothing matched."}`);
      }),
    ),
).pipe(Command.withDescription(searchCatalog.description));

const release = Command.make(
  "release",
  {
    ...addressFlags,
    json,
    id: Argument.Int("id").pipe(Argument.withDescription("The release id"), Argument.withSchema(ReleaseId)),
  },
  (flags) =>
    withService(flags, (client) =>
      Effect.gen(function* () {
        const found = yield* client.lookUpRelease({ releaseId: flags.id });
        yield* flags.json ? printJson(lookUpRelease.output, found) : Console.log(describeRelease(found));
      }),
    ),
).pipe(Command.withDescription(lookUpRelease.description));

const ask = Command.make(
  "ask",
  {
    ...addressFlags,
    json,
    message: Argument.String("message").pipe(
      Argument.withDescription("What to ask"),
      Argument.withSchema(askAgent.input.fields.message),
    ),
  },
  (flags) =>
    withService(
      flags,
      (client) =>
        Effect.gen(function* () {
          const random = yield* SecureRandom.SecureRandom;
          const requestId = yield* random.uuidV4();
          const reply = yield* client.askAgent({ message: flags.message, requestId });
          if (flags.json) return yield* printJson(askAgent.output, reply);
          yield* Console.log(reply.answer);
          if (reply.estimatedCostUsd > 0) {
            yield* Console.error(`${reply.model}, about $${reply.estimatedCostUsd.toFixed(6)}`);
          }
        }),
      AGENT_DEADLINE,
    ),
).pipe(Command.withDescription(askAgent.description));

const dig = Command.make(
  "dig",
  {
    ...addressFlags,
    json,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Dig even when the crate is full enough"),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    withService(
      flags,
      (client) =>
        Effect.gen(function* () {
          const done = yield* client.digNow({ force: flags.force, wait: true });
          yield* flags.json
            ? printJson(digNow.output, done)
            : Console.log(describeDig(done.report, done.remaining));
        }),
      DIG_DEADLINE,
    ),
).pipe(Command.withDescription(digNow.description));

const likes = Command.make("likes", { ...addressFlags, json }, (flags) =>
  withService(flags, (client) =>
    Effect.gen(function* () {
      const found = yield* client.listLikes({});
      if (flags.json) return yield* printJson(listLikes.output, found);
      const releases = found.likes.map(({ sleeve }) => describeRelease(sleeve.release)).join("\n");
      yield* Console.log(`${modeNote(found.mode)}${releases || "Nothing liked yet."}`);
    }),
  ),
).pipe(Command.withDescription(listLikes.description));

const taste = Command.make("taste", { ...addressFlags, json }, (flags) =>
  withService(flags, (client) =>
    Effect.gen(function* () {
      const found = yield* client.readTaste({});
      yield* flags.json ? printJson(readTaste.output, found) : Console.log(describeTaste(found));
    }),
  ),
).pipe(Command.withDescription(readTaste.description));

const steer = Command.make(
  "steer",
  {
    ...addressFlags,
    json,
    text: Argument.String("direction").pipe(
      Argument.withDescription("Where to look, in plain words. Leave it out to clear the direction"),
      Argument.withSchema(DirectionText),
      Argument.optional,
    ),
    lasting: Flag.Boolean("lasting").pipe(
      Flag.withDescription("Keep it until it is changed, instead of for this crate"),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    withService(flags, (client) =>
      Effect.gen(function* () {
        const set = yield* client.steerDig({
          text: Option.getOrNull(flags.text),
          scope: flags.lasting ? "lasting" : "crate",
        });
        yield* flags.json ? printJson(steerDig.output, set) : Console.log(describeDirection(set.direction));
      }),
    ),
).pipe(Command.withDescription("Say in plain words where to look next, or clear that"));

const collection = Command.make(
  "collection",
  {
    ...addressFlags,
    json,
    file: Argument.String("file").pipe(
      Argument.withDescription("The CSV file from Discogs, under Settings, Export"),
      Argument.optional,
    ),
    forget: Flag.Boolean("forget").pipe(
      Flag.withDescription("Forget every record you said you own"),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      if (flags.forget) {
        return yield* withService(flags, (client) =>
          client
            .forgetCollection({})
            .pipe(Effect.flatMap(({ forgotten }) => Console.log(`Forgot ${forgotten} records.`))),
        );
      }
      if (Option.isNone(flags.file)) {
        return yield* new CliError.UserError({
          cause: undefined,
          userMessage: "Name the exported file, or use --forget.",
        });
      }
      const files = yield* FileSystem.FileSystem;
      const csv = yield* files.readFileString(flags.file.value).pipe(
        Effect.mapError(() => new CollectionUnreadable()),
        readable,
      );
      yield* withService(flags, (client) =>
        Effect.gen(function* () {
          const read = yield* client.importCollection({ csv });
          if (flags.json) return yield* printJson(importCollection.output, read);
          const skipped = read.skippedRows === 0 ? "" : ` Skipped ${read.skippedRows} rows without an id.`;
          yield* Console.log(`Picky will leave out the ${read.owned} records you own.${skipped}`);
        }),
      );
    }),
).pipe(Command.withDescription(importCollection.description));

const health = Command.make("health", { ...addressFlags, json }, (flags) =>
  withService(flags, (client) =>
    Effect.gen(function* () {
      const status = yield* client.serviceStatus({});
      if (flags.json) return yield* printJson(serviceStatus.output, status);
      yield* Console.log(
        `ok: Picky ${status.version}, ${status.mode} mode, ${status.agent.inference} inference`,
      );
    }),
  ),
).pipe(Command.withDescription("Check that the service answers and its database works"));

const doctorCommand = Command.make(
  "doctor",
  {
    ...addressFlags,
    ...catalogFlags,
    live: Flag.Boolean("live").pipe(
      Flag.withDescription("Also call each connector once with a free, read-only request"),
      Flag.withDefault(false),
    ),
    paid: Flag.Boolean("paid").pipe(
      Flag.withDescription("Also send one small paid model request, far below one cent"),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    doctor({
      url: clientUrl(flags),
      catalog: catalogLocation(flags),
      live: flags.live,
      paid: flags.paid,
    }).pipe(readable),
).pipe(Command.withDescription("Check this machine's setup. Offline unless --live or --paid is given"));

export const picky = Command.make("picky").pipe(
  Command.withDescription(
    "Dig for vinyl. Settings come from flags, then PICKY_ variables, then the config file",
  ),
  Command.withSubcommands([
    serve,
    crate,
    dig,
    likes,
    taste,
    steer,
    collection,
    search,
    release,
    ask,
    health,
    doctorCommand,
  ]),
);
