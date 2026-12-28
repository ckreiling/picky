import { Effect, Schema } from "effect";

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

/** A video that Discogs users linked to a release. Its recording may differ from the pressing. */
export const Video = Schema.Struct({
  youtubeId: Schema.String.check(Schema.isPattern(/^[\w-]{11}$/)),
  title: Schema.String,
  seconds: Schema.NullOr(PositiveInt),
});
export type Video = typeof Video.Type;

/** Someone credited on a release, in the words Discogs uses for the role. */
export const Credit = Schema.Struct({
  artistId: PositiveInt,
  name: Schema.NonEmptyString,
  role: Schema.String,
  /** The tracks the credit is for, or `null` when it is for the whole release. */
  tracks: Schema.NullOr(Schema.String),
});
export type Credit = typeof Credit.Type;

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
  // Search results do not have these two. Records stored by older versions do not either.
  videos: Schema.Array(Video).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  credits: Schema.Array(Credit).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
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

/**
 * Why a dig went looking where it found a record: `start` before Picky knows
 * anything, `asked` for a direction or a followed thread, `close` to a like,
 * `side-step` one move away from it, and `wildcard` for none of these.
 */
export const Lane = Schema.Literals(["start", "asked", "close", "side-step", "wildcard"]);
export type Lane = typeof Lane.Type;

/** A record waiting in the crate, with why it is there. */
export const Sleeve = Schema.Struct({
  albumKey: AlbumKey,
  release: Release,
  note: Schema.String,
  /** The facts the note relies on. */
  evidence: Schema.Array(Schema.String),
  lane: Lane.pipe(Schema.withDecodingDefaultKey(Effect.succeed("start"))),
});
export type Sleeve = typeof Sleeve.Type;

const ShortText = Schema.NonEmptyString.check(Schema.isMaxLength(200));

export const ThreadKind = Schema.Literals(["style", "artist", "label", "player", "place"]);
export type ThreadKind = typeof ThreadKind.Type;

/** One part of a listener's taste that can be steered alone, such as a label or a player. */
export const ThreadRef = Schema.Struct({ id: ShortText, kind: ThreadKind, name: ShortText });
export type ThreadRef = typeof ThreadRef.Type;

/** What the listener said about a thread. `auto` leaves it to their votes. */
export const Stance = Schema.Literals(["auto", "more", "explore", "less", "pause"]);
export type Stance = typeof Stance.Type;

/** What Picky made of a direction, so the listener can see it before it matters. */
export const Reading = Schema.Struct({
  /** The words that go to the catalog search. Empty when there is only something to avoid. */
  search: Schema.String,
  styles: Schema.Array(Schema.String),
  countries: Schema.Array(Schema.String),
  years: Schema.NullOr(Schema.Struct({ from: Schema.Int, to: Schema.Int })),
  /** Styles and countries to leave out. */
  avoid: Schema.Array(Schema.String),
  /** Look past the records everyone already wants. */
  deep: Schema.Boolean,
});
export type Reading = typeof Reading.Type;

export const DirectionText = Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(300));

/** `crate` ends after the next few votes. `lasting` stays until it is changed. */
export const DirectionScope = Schema.Literals(["crate", "lasting"]);
export type DirectionScope = typeof DirectionScope.Type;

export const Direction = Schema.Struct({
  text: DirectionText,
  scope: DirectionScope,
  reading: Reading,
  /** How many more votes it lasts, or `null` when it is lasting. */
  votesLeft: Schema.NullOr(Schema.Int),
});
export type Direction = typeof Direction.Type;

/** What the last search for records did. */
export const DigReport = Schema.Struct({
  finishedAt: Schema.DateTimeUtcFromString,
  /** How many catalog entries it considered. */
  looked: Schema.Int,
  added: Schema.Int,
  /** What went wrong, in a sentence, even when it still found something. */
  problem: Schema.NullOr(Schema.String),
});
export type DigReport = typeof DigReport.Type;

export const DigStatus = Schema.Struct({
  digging: Schema.Boolean,
  last: Schema.NullOr(DigReport),
  /** When Picky tries again by itself after a dig that failed or found nothing new. */
  nextTryAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type DigStatus = typeof DigStatus.Type;

export const Crate = Schema.Struct({
  mode: Mode,
  /** The next unreviewed sleeve, or `null` when the crate is finished or empty. */
  sleeve: Schema.NullOr(Sleeve),
  /** The threads this sleeve belongs to, with what the listener said about each. */
  threads: Schema.Array(Schema.Struct({ thread: ThreadRef, stance: Stance })),
  /** The cover after this one, so the page can load it early. */
  nextCoverUrl: Schema.NullOr(Schema.String),
  remaining: Schema.Int,
  total: Schema.Int,
  direction: Schema.NullOr(Direction),
  dig: DigStatus,
});
export type Crate = typeof Crate.Type;

/** A thread with where it comes from. */
export const Thread = Schema.Struct({
  thread: ThreadRef,
  stance: Stance,
  liked: Schema.Int,
  passed: Schema.Int,
  owned: Schema.Int,
  /** Titles of a few albums behind it, likes first. */
  albums: Schema.Array(Schema.String),
});
export type Thread = typeof Thread.Type;

export const Taste = Schema.Struct({
  mode: Mode,
  threads: Schema.Array(Thread),
  direction: Schema.NullOr(Direction),
  /** How many records the listener told Picky they own. */
  owned: Schema.Int,
  liked: Schema.Int,
  passed: Schema.Int,
});
export type Taste = typeof Taste.Type;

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

/** A liked record, with everything needed to look at it and hear it again. */
export const Like = Schema.Struct({
  voteId: VoteId,
  likedAt: Schema.DateTimeUtcFromString,
  sleeve: Sleeve,
});
export type Like = typeof Like.Type;
