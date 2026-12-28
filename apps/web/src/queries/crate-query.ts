import { type Crate, PickyRpcs } from "@picky/contracts";
import { AsyncResult } from "effect/reactivity";
import { UiRpc } from "effect/ui";

import { Api } from "../services/api.ts";
import { ListenerTag } from "./tags.ts";

/**
 * Digs run in the service, so the page asks how they are going: often during
 * one, seldom otherwise. After a failed look nothing works until one succeeds,
 * so the next is soon.
 */
export const nextLook = (result: AsyncResult.AsyncResult<Crate, unknown>) => {
  if (AsyncResult.isFailure(result)) return "3 seconds";
  return AsyncResult.isSuccess(result) && result.value.dig.digging ? "1 second" : "15 seconds";
};

/** The record on top of the crate, and what the dig is doing. */
export class CrateQuery extends UiRpc.QueryService<CrateQuery>()("crate/CrateQuery", {
  group: PickyRpcs,
  client: Api,
  tag: "openCrate",
  staleTime: "10 seconds",
  refetchInterval: nextLook,
  tags: [ListenerTag],
}) {}
