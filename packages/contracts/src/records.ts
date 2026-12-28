import { Schema } from "effect";

/** Whether the process runs on invented records or on real connectors. */
export const Mode = Schema.Literals(["fixture", "live"]);
export type Mode = typeof Mode.Type;

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

export const ReleaseId = PositiveInt.pipe(Schema.brand("ReleaseId"));
export type ReleaseId = typeof ReleaseId.Type;

/** Where a release came from. Fixture ids are never Discogs ids. */
export const ReleaseSource = Schema.Union([
  Schema.TaggedStruct("Fixture", { releaseId: ReleaseId }),
  Schema.TaggedStruct("Discogs", {
    releaseId: ReleaseId,
    /** `null` when Discogs has no master. Discogs writes that as 0 or omits it. */
    masterId: Schema.NullOr(PositiveInt),
  }),
]);
export type ReleaseSource = typeof ReleaseSource.Type;

export const Release = Schema.Struct({
  source: ReleaseSource,
  artist: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  year: Schema.NullOr(Schema.Int),
  /** Where this pressing was released, not where the artist is from. */
  country: Schema.NullOr(Schema.String),
  label: Schema.NullOr(Schema.String),
  catalogNumber: Schema.NullOr(Schema.String),
  pressing: Schema.NullOr(Schema.String),
  genres: Schema.Array(Schema.String),
  styles: Schema.Array(Schema.String),
  coverUrl: Schema.NullOr(Schema.String),
});
export type Release = typeof Release.Type;

/** Identifies an album across its pressings. Votes and queue slots use it. */
export const AlbumKey = Schema.NonEmptyString.pipe(Schema.brand("AlbumKey"));
export type AlbumKey = typeof AlbumKey.Type;

/**
 * Groups pressings by Discogs master. A release without a master stands alone,
 * so unlinked releases never collapse into one album.
 */
export const albumKeyOf = (source: ReleaseSource): AlbumKey => {
  if (source._tag === "Fixture") {
    return AlbumKey.make(`fixture/${source.releaseId}`);
  }
  return AlbumKey.make(
    source.masterId === null ? `discogs/release/${source.releaseId}` : `discogs/master/${source.masterId}`,
  );
};

/** A record waiting in the crate, with why it is there. */
export const Sleeve = Schema.Struct({
  albumKey: AlbumKey,
  release: Release,
  note: Schema.String,
  /** The facts the note relies on. */
  evidence: Schema.Array(Schema.String),
});
export type Sleeve = typeof Sleeve.Type;

export const Crate = Schema.Struct({
  mode: Mode,
  /** The next unreviewed sleeve, or `null` when the crate is finished or empty. */
  sleeve: Schema.NullOr(Sleeve),
  remaining: Schema.Int,
  total: Schema.Int,
});
export type Crate = typeof Crate.Type;

export const Verdict = Schema.Literals(["like", "pass"]);
export type Verdict = typeof Verdict.Type;

export const VoteId = PositiveInt.pipe(Schema.brand("VoteId"));
export type VoteId = typeof VoteId.Type;

export const Vote = Schema.Struct({
  voteId: VoteId,
  albumKey: AlbumKey,
  artist: Schema.String,
  title: Schema.String,
  verdict: Verdict,
  castAt: Schema.DateTimeUtcFromString,
});
export type Vote = typeof Vote.Type;

export const VoteHistory = Schema.Struct({
  liked: Schema.Int,
  passed: Schema.Int,
  /** Newest first. The first entry is the only one that can be undone. */
  recent: Schema.Array(Vote),
});
export type VoteHistory = typeof VoteHistory.Type;
