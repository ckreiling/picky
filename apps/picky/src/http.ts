import { PickyHttpApi, PickyRpcs, RPC_PATH } from "@picky/contracts";
import { Capabilities } from "@picky/core";
import { Layer } from "effect";
import { HttpStaticServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { SecurityLayer } from "./security.ts";

// Each surface maps names to the same handlers. Neither has logic of its own.

const RpcHandlers = PickyRpcs.toLayer({
  openCrate: Capabilities.openCrate.run,
  searchCatalog: Capabilities.searchCatalog.run,
  lookUpRelease: Capabilities.lookUpRelease.run,
  castVote: Capabilities.castVote.run,
  undoVote: Capabilities.undoVote.run,
  setAside: Capabilities.setAside.run,
  voteHistory: Capabilities.voteHistory.run,
  listLikes: Capabilities.listLikes.run,
  readTaste: Capabilities.readTaste.run,
  setThread: Capabilities.setThread.run,
  steerDig: Capabilities.steerDig.run,
  digNow: Capabilities.digNow.run,
  importCollection: Capabilities.importCollection.run,
  forgetCollection: Capabilities.forgetCollection.run,
  askAgent: Capabilities.askAgent.run,
  serviceStatus: Capabilities.serviceStatus.run,
});

const RpcRoute = RpcServer.layerHttp({ group: PickyRpcs, path: RPC_PATH, protocol: "http" }).pipe(
  Layer.provide(RpcHandlers),
  Layer.provide(RpcSerialization.layerNdjson),
);

const ApiHandlers = HttpApiBuilder.group(PickyHttpApi, "picky", (handlers) =>
  handlers.handleAll({
    serviceStatus: () => Capabilities.serviceStatus.run({}),
    openCrate: () => Capabilities.openCrate.run({}),
  }),
);

const ApiRoutes = HttpApiBuilder.layer(PickyHttpApi).pipe(Layer.provide(ApiHandlers));

/** Everything the service answers: RPC, the JSON API and the built web app. */
export const layerRoutes = (webRoot: string) =>
  Layer.mergeAll(
    RpcRoute,
    ApiRoutes,
    HttpStaticServer.layer({ root: webRoot, cacheControl: "no-cache" }),
    SecurityLayer,
  );
