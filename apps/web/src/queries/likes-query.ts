import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { Api } from "../services/api.ts";
import { ListenerTag } from "./tags.ts";

/** Every liked record, newest first. */
export class LikesQuery extends UiRpc.QueryService<LikesQuery>()("likes/LikesQuery", {
  group: PickyRpcs,
  client: Api,
  tag: "listLikes",
  staleTime: "30 seconds",
  tags: [ListenerTag],
}) {}
