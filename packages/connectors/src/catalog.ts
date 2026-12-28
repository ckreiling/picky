import { ReleaseCatalog } from "@picky/core";
import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { readRelease } from "./discogs.ts";
import { ConnectorGateway } from "./gateway.ts";
import { type CatalogLocation, searchDocuments } from "./pinecone.ts";

/** The live catalog: Pinecone finds releases, Discogs has their full details. */
export const layerLiveCatalog = (location: CatalogLocation | undefined) =>
  Layer.effect(
    ReleaseCatalog,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const gateway = yield* ConnectorGateway;
      return ReleaseCatalog.of({
        search: searchDocuments(http, gateway, location),
        lookUp: readRelease(http, gateway),
      });
    }),
  );
