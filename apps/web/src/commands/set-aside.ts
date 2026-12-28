import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

/** Puts the current record at the back of the crate without judging it. */
export class SetAside extends UiRpc.CommandService<SetAside>()("crate/SetAside", {
  group: PickyRpcs,
  client: Api,
  tag: "setAside",
  invalidates: () => [ListenerTag],
}) {}
