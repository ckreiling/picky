import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

export class CastVote extends UiRpc.CommandService<CastVote>()("crate/CastVote", {
  group: PickyRpcs,
  client: Api,
  tag: "castVote",
  invalidates: () => [ListenerTag],
}) {}
