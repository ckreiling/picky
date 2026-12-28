import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

/** Sets or clears where to look next. */
export class SteerDig extends UiRpc.CommandService<SteerDig>()("taste/SteerDig", {
  group: PickyRpcs,
  client: Api,
  tag: "steerDig",
  invalidates: () => [ListenerTag],
  // In the order they were pressed, so the last one is also the one that Undo takes back.
  mode: "queue",
}) {}
