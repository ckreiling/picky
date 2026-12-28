import { Rpc, RpcGroup } from "effect/rpc";

import {
  askAgent,
  castVote,
  digNow,
  forgetCollection,
  importCollection,
  listLikes,
  lookUpRelease,
  openCrate,
  readTaste,
  searchCatalog,
  serviceStatus,
  setAside,
  setThread,
  steerDig,
  undoVote,
  voteHistory,
} from "./capabilities.ts";
import type { AllowedOn, Contract, InputFields, PlainSchema, Surface } from "./contract.ts";

const toRpc = <
  const Name extends string,
  Fields extends InputFields,
  Output extends PlainSchema,
  Failure extends PlainSchema,
  Allowed extends Surface,
>(
  contract: Contract<Name, Fields, Output, Failure, Allowed> & AllowedOn<Allowed, "rpc">,
) =>
  Rpc.make(contract.name, {
    payload: contract.input,
    success: contract.output,
    error: contract.failure,
  });

/** What the browser and the `picky` client call. Safe to import in a browser. */
export const PickyRpcs = RpcGroup.make(
  toRpc(openCrate),
  toRpc(searchCatalog),
  toRpc(lookUpRelease),
  toRpc(castVote),
  toRpc(undoVote),
  toRpc(setAside),
  toRpc(voteHistory),
  toRpc(listLikes),
  toRpc(readTaste),
  toRpc(setThread),
  toRpc(steerDig),
  toRpc(digNow),
  toRpc(importCollection),
  toRpc(forgetCollection),
  toRpc(askAgent),
  toRpc(serviceStatus),
);

export const RPC_PATH = "/rpc";
