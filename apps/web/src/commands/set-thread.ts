import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

/** Asks for more or less of one thread. */
export class SetThread extends UiRpc.CommandService<SetThread>()("taste/SetThread", {
  group: PickyRpcs,
  client: Api,
  tag: "setThread",
  invalidates: () => [ListenerTag],
  // In the order they were pressed, so the last one is also the one that Undo takes back.
  mode: "queue",
}) {}
