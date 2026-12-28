import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

/** Sends a collection export, so Picky skips those records. */
export class ImportCollection extends UiRpc.CommandService<ImportCollection>()("taste/ImportCollection", {
  group: PickyRpcs,
  client: Api,
  tag: "importCollection",
  invalidates: () => [ListenerTag],
}) {}
