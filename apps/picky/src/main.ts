#!/usr/bin/env -S bun --no-env-file
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { SecureRandom } from "effect/crypto";

import { picky } from "./cli.ts";
import { ConfigFileLayer } from "./config-file.ts";
import { VERSION } from "./version.ts";

const MainLayer = ConfigFileLayer.pipe(
  Layer.tapError(({ message }) => Console.error(message)),
  Layer.provideMerge(Layer.merge(BunServices.layer, SecureRandom.layerWebCrypto)),
);

picky.pipe(Command.run({ version: VERSION }), Effect.provide(MainLayer), BunRuntime.runMain);
