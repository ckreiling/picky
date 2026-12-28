import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

export class UndoVote extends UiRpc.CommandService<UndoVote>()("crate/UndoVote", {
  group: PickyRpcs,
  client: Api,
  tag: "undoVote",
  invalidates: () => [ListenerTag],
}) {}
