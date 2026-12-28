import { Release, type ReleaseId, ReleaseNotFound, UpstreamUnavailable } from "@picky/contracts";
import type { CatalogQuery } from "@picky/core";
import { Array, Effect, Redacted, Schema } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";

import { askOnce } from "./ask-once.ts";
import { call, type Turns } from "./call.ts";
import type { ConnectorGateway } from "./gateway.ts";
import { makePace } from "./pace.ts";

const Named = Schema.Struct({ name: Schema.String, id: Schema.optionalKey(Schema.NullOr(Schema.Int)) });

const Credited = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  role: Schema.optionalKey(Schema.NullOr(Schema.String)),
  tracks: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const LinkedVideo = Schema.Struct({
  uri: Schema.String,
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  duration: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  embed: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});

const DiscogsRelease = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  artists: Schema.Array(Named),
  year: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  country: Schema.optionalKey(Schema.NullOr(Schema.String)),
  master_id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  labels: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
        name: Schema.String,
        catno: Schema.optionalKey(Schema.String),
      }),
    ),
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
  videos: Schema.optionalKey(Schema.NullOr(Schema.Array(LinkedVideo))),
  extraartists: Schema.optionalKey(Schema.NullOr(Schema.Array(Credited))),
});

/** Discogs writes "Name (2)" to tell apart artists and labels that share a name. */
export const plainName = (name: string) => name.replace(/ \(\d+\)$/, "");

const textOrNull = (value: string | null | undefined) =>
  value === undefined || value === null || value.trim() === "" ? null : value;

/** Zero is how Discogs writes "unknown" for years and masters. */
const numberOrNull = (value: number | null | undefined) =>
  value === undefined || value === null || value <= 0 ? null : value;

/** Discogs uses one id for every compilation. It stands for nobody. */
const VARIOUS_ID = 194;

/** A page shows a choice of videos and the agent reads them, so there is an end to both. */
const MOST_VIDEOS = 20;
const MOST_CREDITS = 60;

/** The id in a YouTube address. Discogs only links to YouTube, in one of two forms. */
const youtubeIdOf = (uri: string) => {
  if (!URL.canParse(uri)) return undefined;
  const { hostname, pathname, protocol, searchParams } = new URL(uri);
  if (protocol !== "https:" && protocol !== "http:") return undefined;
  const host = hostname.replace(/^(?:www|m|music)\./, "");
  const id = host === "youtu.be" ? pathname.slice(1) : host === "youtube.com" ? searchParams.get("v") : null;
  return id !== null && /^[\w-]{11}$/.test(id) ? id : undefined;
};

const toVideos = (videos: ReadonlyArray<typeof LinkedVideo.Type>) => {
  const seen = new Set<string>();
  return videos
    .flatMap(({ duration, embed, title, uri }) => {
      const youtubeId = youtubeIdOf(uri);
      if (youtubeId === undefined || embed === false || seen.has(youtubeId)) return [];
      seen.add(youtubeId);
      const seconds = Math.round(duration ?? 0);
      return [{ youtubeId, title: textOrNull(title) ?? "Untitled video", seconds: numberOrNull(seconds) }];
    })
    .slice(0, MOST_VIDEOS);
};

const COVER_ORIGIN = "https://i.discogs.com/";

const toRelease = (found: typeof DiscogsRelease.Type) => {
  const [label] = found.labels ?? [];
  const [format] = found.formats ?? [];
  // Some releases only have secondary images. The first is usually the front.
  const images = (found.images ?? []).filter(({ uri }) => uri.startsWith(COVER_ORIGIN));
  const cover = images.find(({ type }) => type === "primary") ?? images[0];
  return {
    source: { _tag: "Discogs", releaseId: found.id, masterId: numberOrNull(found.master_id) },
    artist: [...new Set(found.artists.map(({ name }) => plainName(name)))].join(", "),
    title: found.title,
    year: numberOrNull(found.year),
    country: textOrNull(found.country),
    label: label === undefined ? null : plainName(label.name),
    ...(typeof label?.id === "number" && label.id > 0 && { labelId: label.id }),
    catalogNumber: textOrNull(label?.catno),
    pressing: format === undefined ? null : [format.name, ...(format.descriptions ?? [])].join(", "),
    genres: found.genres ?? [],
    styles: found.styles ?? [],
    coverUrl: cover?.uri ?? null,
    videos: toVideos(found.videos ?? []),
    leaders: found.artists.flatMap(({ id, name }) =>
      id === undefined || id === null || id <= 0 || id === VARIOUS_ID || name === ""
        ? []
        : [{ artistId: id, name: plainName(name) }],
    ),
    credits: (found.extraartists ?? [])
      .filter(({ id, name }) => id > 0 && name !== "")
      .slice(0, MOST_CREDITS)
      .map(({ id, name, role, tracks }) => ({
        artistId: id,
        name: plainName(name),
        role: role ?? "",
        tracks: textOrNull(tracks),
      })),
  };
};

const unavailable = (reason: UpstreamUnavailable["reason"]) =>
  new UpstreamUnavailable({ upstream: "Discogs", reason });

// The two routes below are the only ones Picky knows, and both are public
// data. The connector can reach the owner's collection, and nothing here can
// ask for it.

/** Discogs allows 60 requests in any minute. The rest is for someone else on the same account. */
const REQUESTS_A_MINUTE = 54;
/**
 * What the listener just asked for finds this many free, however much was dug
 * before: enough for its searches and the first few records.
 */
const KEPT_FOR_REQUESTS = { awaited: 12, quiet: 24 };
/** Discogs allows 60, so these fit in what is never used otherwise. */
const PROBES = { most: 5, every: "5 seconds" } as const;

/**
 * Everything Picky asks of Discogs goes through here: at most so many requests
 * a minute, and the same question only once in a while. A dig that starts over
 * because the listener changed their mind then costs next to nothing.
 */
export const makeDiscogs = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  gateway: ConnectorGateway["Service"],
) {
  const turns = yield* makePace(REQUESTS_A_MINUTE, "1 minute", KEPT_FOR_REQUESTS, PROBES);
  return {
    readRelease: yield* askOnce(readRelease(http, gateway, turns), { capacity: 500, keep: "1 hour" }),
    searchReleases: searchReleases(
      yield* askOnce(readSearchPage(http, gateway, turns), { capacity: 300, keep: "10 minutes" }),
    ),
  };
});

/** Reads one public release. */
const readRelease =
  (http: HttpClient.HttpClient, gateway: ConnectorGateway["Service"], turns: Turns) =>
  (releaseId: ReleaseId): Effect.Effect<Release, ReleaseNotFound | UpstreamUnavailable> =>
    Effect.gen(function* () {
      const base = Redacted.value(yield* gateway.baseUrl("Discogs"));
      const found = yield* call(
        http,
        HttpClientRequest.get(`${base}/releases/${releaseId}`),
        DiscogsRelease,
        turns,
      ).pipe(
        Effect.mapError(({ reason, status }) =>
          status === 404 ? new ReleaseNotFound({ releaseId }) : unavailable(reason),
        ),
      );
      return yield* Schema.decodeUnknownEffect(Release)(toRelease(found)).pipe(
        Effect.mapError(() => unavailable("invalid-response")),
      );
    });

/**
 * A search result. Discogs also says whether the connected account has the
 * release. That is private, so it is left out here and never decoded.
 */
const Found = Schema.Struct({
  id: Schema.Int,
  title: Schema.String,
  year: Schema.optionalKey(Schema.NullOr(Schema.String)),
  country: Schema.optionalKey(Schema.NullOr(Schema.String)),
  master_id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  label: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  catno: Schema.optionalKey(Schema.NullOr(Schema.String)),
  format: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  genre: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  style: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
});

const SearchPage = Schema.Struct({ results: Schema.Array(Found) });

/** Search joins artist and title, and marks a name that is spelled differently on the sleeve. */
const splitTitle = (joined: string) => {
  const at = joined.indexOf(" - ");
  const artist = at < 0 ? "" : joined.slice(0, at);
  return {
    artist: plainName(artist.replace(/\*/g, "").replace(/ \(\d+\)(?=[ ,=&]|$)/g, "")).trim(),
    title: (at < 0 ? joined : joined.slice(at + 3)).trim(),
  };
};

const fromSearch = (found: typeof Found.Type) => {
  const [label] = found.label ?? [];
  return {
    source: { _tag: "Discogs", releaseId: found.id, masterId: numberOrNull(found.master_id) },
    ...splitTitle(found.title),
    year: numberOrNull(Number.parseInt(found.year ?? "", 10) || null),
    country: textOrNull(found.country),
    label: label === undefined ? null : plainName(label),
    catalogNumber: textOrNull(found.catno),
    pressing: textOrNull((found.format ?? []).join(", ")),
    genres: found.genre ?? [],
    styles: found.style ?? [],
    coverUrl: null,
  };
};

const decodeRelease = Schema.decodeUnknownOption(Release);

const PAST_FAVOURITES = 2;

/** Reads one page of search results, by the search part of its address. */
const readSearchPage =
  (http: HttpClient.HttpClient, gateway: ConnectorGateway["Service"], turns: Turns) =>
  (params: string): Effect.Effect<ReadonlyArray<Release>, UpstreamUnavailable> =>
    Effect.gen(function* () {
      const base = Redacted.value(yield* gateway.baseUrl("Discogs"));
      const { results } = yield* call(
        http,
        HttpClientRequest.get(`${base}/database/search`).pipe(
          HttpClientRequest.setUrlParams(new URLSearchParams(params)),
        ),
        SearchPage,
        turns,
      ).pipe(
        // Past the last page there is nothing, which is an answer and not a fault.
        Effect.catchIf(
          ({ status }) => status === 404,
          () => Effect.succeed({ results: [] }),
        ),
        Effect.mapError(({ reason }) => unavailable(reason)),
      );
      return Array.getSomes(results.map((found) => decodeRelease(fromSearch(found))));
    });

/** Searches the public database for albums on vinyl, the ones collectors want most first. */
const searchReleases =
  (readPage: (params: string) => Effect.Effect<ReadonlyArray<Release>, UpstreamUnavailable>) =>
  (query: CatalogQuery): Effect.Effect<ReadonlyArray<Release>, UpstreamUnavailable> =>
    Effect.gen(function* () {
      const [style] = query.styles ?? [];
      const [genre] = query.genres ?? [];
      const facts = {
        ...(style !== undefined && { style }),
        ...(genre !== undefined && { genre }),
        ...(query.country !== undefined && { country: query.country }),
        ...(query.years !== undefined && { year: `${query.years.from}-${query.years.to}` }),
        ...(query.label !== undefined && { label: query.label }),
        ...(query.artist !== undefined && { artist: query.artist }),
        ...(query.credit !== undefined && { credit: query.credit.name }),
      };
      const at = (page: number) =>
        readPage(
          new URLSearchParams({
            type: "release",
            format: "LP",
            ...(Object.keys(facts).length === 0 ? { q: query.plain ?? query.text } : facts),
            sort: "want",
            sort_order: "desc",
            per_page: `${query.limit}`,
            page: `${page + 1}`,
          }).toString(),
        );
      // Discogs has no measure of obscurity. Past the first pages come fewer collectors' favourites.
      const page = (query.page ?? 0) + (query.depth === "deep" ? PAST_FAVOURITES : 0);
      const asked = yield* at(page);
      return asked.length === 0 && page > 0 ? yield* at(0) : asked;
    });
