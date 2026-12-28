import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { Api } from "../services/api.ts";
import { ListenerTag } from "./tags.ts";

/** The listener's votes. The newest one is what Undo takes back. */
export class HistoryQuery extends UiRpc.QueryService<HistoryQuery>()("crate/HistoryQuery", {
  group: PickyRpcs,
  client: Api,
  tag: "voteHistory",
  staleTime: "30 seconds",
  tags: [ListenerTag],
}) {}
