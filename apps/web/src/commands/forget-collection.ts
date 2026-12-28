import { PickyRpcs } from "@picky/contracts";
import { UiRpc } from "effect/ui";

import { ListenerTag } from "../queries/tags.ts";
import { Api } from "../services/api.ts";

/** Forgets which records the listener owns. */
export class ForgetCollection extends UiRpc.CommandService<ForgetCollection>()("taste/ForgetCollection", {
  group: PickyRpcs,
  client: Api,
  tag: "forgetCollection",
  invalidates: () => [ListenerTag],
}) {}
