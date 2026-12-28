import type { UpstreamUnavailable } from "@picky/contracts";
import { type CatalogQuery, type Finds, ReleaseCatalog } from "@picky/core";
import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";

import { makeDiscogs } from "./discogs.ts";
import { ConnectorGateway } from "./gateway.ts";
import { type CatalogLocation, searchDocuments } from "./pinecone.ts";

/** What a search by meaning can answer. The index has no credits and matches names loosely. */
const isPlain = ({ artist, credit, label }: CatalogQuery) =>
  artist === undefined && credit === undefined && label === undefined;

const PLAIN_SEARCH = { depth: "wanted" } as const;

/**
 * The live catalog. Discogs finds releases by fact and has their full details,
 * and that is enough. With a Pinecone index too, searches that go deep are by
 * meaning. When one of the two is down, the other stands in where it can.
 */
export const layerLiveCatalog = (location: CatalogLocation | undefined) =>
  Layer.effect(
    ReleaseCatalog,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const gateway = yield* ConnectorGateway;
      const discogs = yield* makeDiscogs(http, gateway);

      const byFact = (query: CatalogQuery, trouble: UpstreamUnavailable | null = null) =>
        discogs
          .searchReleases(query)
          .pipe(Effect.map((releases): Finds => ({ releases, byMeaning: false, trouble })));
      const byMeaning = (at: CatalogLocation, query: CatalogQuery) =>
        searchDocuments(http, gateway, at)(query.text, query.limit, query.loose === true ? {} : query).pipe(
          Effect.map((releases): Finds => ({ releases, byMeaning: true, trouble: null })),
        );

      const find = (query: CatalogQuery): Effect.Effect<Finds, UpstreamUnavailable> => {
        if (location === undefined || !isPlain(query)) return byFact(query);
        const meant = byMeaning(location, query);
        return query.depth === "deep"
          ? meant.pipe(Effect.catch((failure) => byFact(query, failure)))
          : byFact(query).pipe(
              Effect.catch((failure) =>
                meant.pipe(
                  Effect.map((found): Finds => ({ ...found, outage: failure })),
                  Effect.mapError(() => failure),
                ),
              ),
            );
      };
      return ReleaseCatalog.of({
        hasMeaning: location !== undefined,
        // Someone who types words means more than facts, so meaning comes first when there is an index.
        search: (text, limit) => find({ ...PLAIN_SEARCH, text, limit, ...(location && { depth: "deep" }) }),
        find,
        lookUp: discogs.readRelease,
      });
    }),
  );
