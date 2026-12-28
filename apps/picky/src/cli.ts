import {
  askAgent,
  lookUpRelease,
  openCrate,
  ReleaseId,
  searchCatalog,
  SearchLimit,
  serviceStatus,
} from "@picky/contracts";
import { Console, type Duration, Effect, Layer } from "effect";
import { Argument, CliError, Command, Flag } from "effect/cli";
import { SecureRandom } from "effect/crypto";

import { AGENT_DEADLINE, callService, type connect } from "./client.ts";
import { doctor } from "./doctor.ts";
import { describeCrate, describeRelease, modeNote, printJson } from "./print.ts";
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
        yield* Console.log(`${modeNote(found.mode)}${releases || "Nothing matched."}`);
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
  Command.withSubcommands([serve, crate, search, release, ask, health, doctorCommand]),
);
