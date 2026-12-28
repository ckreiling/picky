import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

/** Starts a dig without waiting for it. The crate shows how it is going. */
export class DigNow extends UiRpc.CommandService<DigNow>()("crate/DigNow", {
  group: PickyRpcs,
  client: Api,
  tag: "digNow",
  invalidates: () => [ListenerTag],
}) {}
