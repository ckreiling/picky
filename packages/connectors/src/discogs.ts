import { Release, type ReleaseId, ReleaseNotFound, UpstreamUnavailable } from "@picky/contracts";
import { Effect, Redacted, Schema } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";

import { call } from "./call.ts";
import type { ConnectorGateway } from "./gateway.ts";

const Named = Schema.Struct({ name: Schema.String });

const DiscogsRelease = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  artists: Schema.Array(Named),
  year: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  country: Schema.optionalKey(Schema.NullOr(Schema.String)),
  master_id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  labels: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, catno: Schema.optionalKey(Schema.String) })),
  ),
  formats: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        descriptions: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
  genres: Schema.optionalKey(Schema.Array(Schema.String)),
  styles: Schema.optionalKey(Schema.Array(Schema.String)),
  images: Schema.optionalKey(Schema.Array(Schema.Struct({ type: Schema.String, uri: Schema.String }))),
});

/** Discogs writes "Name (2)" to tell apart artists and labels that share a name. */
const plainName = (name: string) => name.replace(/ \(\d+\)$/, "");

const textOrNull = (value: string | null | undefined) =>
  value === undefined || value === null || value.trim() === "" ? null : value;

/** Zero is how Discogs writes "unknown" for years and masters. */
const numberOrNull = (value: number | null | undefined) =>
  value === undefined || value === null || value <= 0 ? null : value;

const COVER_ORIGIN = "https://i.discogs.com/";

const toRelease = (found: typeof DiscogsRelease.Type) => {
  const [label] = found.labels ?? [];
  const [format] = found.formats ?? [];
  const cover = (found.images ?? []).find(
    ({ type, uri }) => type === "primary" && uri.startsWith(COVER_ORIGIN),
  );
  return {
    source: { _tag: "Discogs", releaseId: found.id, masterId: numberOrNull(found.master_id) },
    artist: found.artists.map(({ name }) => plainName(name)).join(", "),
    title: found.title,
    year: numberOrNull(found.year),
    country: textOrNull(found.country),
    label: label === undefined ? null : plainName(label.name),
    catalogNumber: textOrNull(label?.catno),
    pressing: format === undefined ? null : [format.name, ...(format.descriptions ?? [])].join(", "),
    genres: found.genres ?? [],
    styles: found.styles ?? [],
    coverUrl: cover?.uri ?? null,
  };
};

const unavailable = (reason: UpstreamUnavailable["reason"]) =>
  new UpstreamUnavailable({ upstream: "Discogs", reason });

/**
 * Reads one public release. This is the only Discogs route Picky knows: the
 * connector can reach the owner's collection, and nothing here can ask for it.
 */
export const readRelease =
  (http: HttpClient.HttpClient, gateway: ConnectorGateway["Service"]) =>
  (releaseId: ReleaseId): Effect.Effect<Release, ReleaseNotFound | UpstreamUnavailable> =>
    Effect.gen(function* () {
      const base = Redacted.value(yield* gateway.baseUrl("Discogs"));
      const found = yield* call(
        http,
        HttpClientRequest.get(`${base}/releases/${releaseId}`),
        DiscogsRelease,
      ).pipe(
        Effect.mapError(({ reason, status }) =>
          status === 404 ? new ReleaseNotFound({ releaseId }) : unavailable(reason),
        ),
      );
      return yield* Schema.decodeUnknownEffect(Release)(toRelease(found)).pipe(
        Effect.mapError(() => unavailable("invalid-response")),
      );
    });
