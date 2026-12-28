import { type CatalogQuery, ReleaseCatalog } from "@picky/core";
import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { readRelease, searchReleases } from "./discogs.ts";
import { ConnectorGateway } from "./gateway.ts";
import { type CatalogLocation, searchDocuments } from "./pinecone.ts";

/** What the fallback for a missing search index can use. */
const isPlain = ({ artist, credit, label }: CatalogQuery) =>
  artist === undefined && credit === undefined && label === undefined;

/**
 * The live catalog. Pinecone finds releases by meaning and goes deep, Discogs
 * finds them by fact and has their full details. A dig uses both, and carries
 * on with one when the other is missing or down.
 */
export const layerLiveCatalog = (location: CatalogLocation | undefined) =>
  Layer.effect(
    ReleaseCatalog,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const gateway = yield* ConnectorGateway;
      const byMeaning = searchDocuments(http, gateway, location);
      const byFact = searchReleases(http, gateway);
      const inIndex = (query: CatalogQuery) => byMeaning(query.text, query.limit, query);
      return ReleaseCatalog.of({
        search: byMeaning,
        find: (query) => {
          // The index has no credits and matches names loosely, so it cannot stand in for these.
          if (!isPlain(query)) return byFact(query);
          if (query.depth === "deep") return inIndex(query).pipe(Effect.catch(() => byFact(query)));
          return location === undefined
            ? byFact(query)
            : byFact(query).pipe(
                Effect.catch((failure) => inIndex(query).pipe(Effect.mapError(() => failure))),
              );
        },
        lookUp: readRelease(http, gateway),
      });
    }),
  );
