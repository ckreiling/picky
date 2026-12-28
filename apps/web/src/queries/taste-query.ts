import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { Api } from "../services/api.ts";
import { ListenerTag } from "./tags.ts";

/** What Picky makes of the votes, and what the listener said about it. */
export class TasteQuery extends UiRpc.QueryService<TasteQuery>()("taste/TasteQuery", {
  group: PickyRpcs,
  client: Api,
  tag: "readTaste",
  staleTime: "30 seconds",
  tags: [ListenerTag],
}) {}
