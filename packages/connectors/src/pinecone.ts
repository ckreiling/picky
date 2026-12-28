import { Release, UpstreamUnavailable } from "@picky/contracts";
import type { CatalogQuery } from "@picky/core";
import { Array, Effect, Redacted, Schema } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";

import { call } from "./call.ts";
import { plainName } from "./discogs.ts";
import type { ConnectorGateway } from "./gateway.ts";

/** The catalog to search. Its names are the owner's, so they come from settings. */
export interface CatalogLocation {
  readonly index: string;
  readonly namespace: string;
}

const API_VERSION = "2026-10";

const FIELDS = [
  "artist",
  "title",
  "year",
  "country",
  "label",
  "catno",
  "pressing",
  "genres",
  "styles",
  "master_id",
] as const;

const Text = Schema.optionalKey(Schema.NullOr(Schema.String));
const Whole = Schema.optionalKey(Schema.NullOr(Schema.Int));
const Words = Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String)));

const Matches = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      _id: Schema.String,
      artist: Schema.String,
      title: Schema.String,
      year: Whole,
      country: Text,
      label: Text,
      catno: Text,
      pressing: Text,
      genres: Words,
      styles: Words,
      master_id: Whole,
    }),
  ),
});
type Match = (typeof Matches.Type)["matches"][number];

const positiveOrNull = (value: number | null | undefined) =>
  value === undefined || value === null || value <= 0 ? null : value;

const toRelease = (match: Match) => ({
  source: { _tag: "Discogs", releaseId: Number(match._id), masterId: positiveOrNull(match.master_id) },
  artist: plainName(match.artist),
  title: match.title,
  year: positiveOrNull(match.year),
  country: match.country ?? null,
  label: match.label === null || match.label === undefined ? null : plainName(match.label),
  catalogNumber: match.catno ?? null,
  pressing: match.pressing ?? null,
  genres: match.genres ?? [],
  styles: match.styles ?? [],
  coverUrl: null,
});

const decodeRelease = Schema.decodeUnknownOption(Release);

const unavailable = (reason: UpstreamUnavailable["reason"]) =>
  new UpstreamUnavailable({ upstream: "Pinecone", reason });

/** Facts a match must have. Similar words alone do not hold a search to a year or a country. */
export type CatalogFacts = Partial<Pick<CatalogQuery, "country" | "styles" | "years">>;

const toFilter = ({ country, styles, years }: CatalogFacts) => ({
  ...(styles !== undefined && styles.length > 0 && { styles: { $in: styles } }),
  ...(country !== undefined && { country: { $eq: country } }),
  ...(years !== undefined && { year: { $gte: years.from, $lte: years.to } }),
});

/** Searches the read-only catalog. Pinecone embeds the query; nothing is written. */
export const searchDocuments =
  (
    http: HttpClient.HttpClient,
    gateway: ConnectorGateway["Service"],
    location: CatalogLocation | undefined,
  ) =>
  (
    query: string,
    limit: number,
    facts: CatalogFacts = {},
  ): Effect.Effect<ReadonlyArray<Release>, UpstreamUnavailable> =>
    Effect.gen(function* () {
      if (location === undefined) return yield* unavailable("not-configured");
      const base = Redacted.value(yield* gateway.baseUrl("Pinecone"));
      const index = encodeURIComponent(location.index);
      const namespace = encodeURIComponent(location.namespace);
      const filter = toFilter(facts);
      const request = HttpClientRequest.post(
        `${base}/indexes/${index}/namespaces/${namespace}/documents/search`,
      ).pipe(
        HttpClientRequest.setHeader("x-pinecone-api-version", API_VERSION),
        HttpClientRequest.bodyJsonUnsafe({
          score_by: [{ type: "embed", field: "description", query }],
          top_k: limit,
          include_fields: FIELDS,
          ...(Object.keys(filter).length > 0 && { filter }),
        }),
      );
      const { matches } = yield* call(http, request, Matches).pipe(
        Effect.mapError(({ reason }) => unavailable(reason)),
      );
      const releases = Array.getSomes(matches.map((match) => decodeRelease(toRelease(match))));
      if (releases.length < matches.length) {
        yield* Effect.logWarning(`Skipped ${matches.length - releases.length} incomplete catalog entries`);
      }
      return releases;
    });
