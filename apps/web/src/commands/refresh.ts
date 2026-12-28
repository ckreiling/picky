import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";

/** Reads everything again. For when the service says the page is out of date. */
export class Refresh extends Command.Service<Refresh>()("crate/Refresh", {
  success: Schema.Void,
  invalidates: () => [ListenerTag],
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}
