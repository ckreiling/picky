import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { Api } from "../services/api.ts";
import { CrateTag } from "./tags.ts";

/** The record on top of the crate. */
export class CrateQuery extends UiRpc.QueryService<CrateQuery>()("crate/CrateQuery", {
  group: PickyRpcs,
  client: Api,
  tag: "openCrate",
  staleTime: "30 seconds",
  tags: [CrateTag],
}) {}
