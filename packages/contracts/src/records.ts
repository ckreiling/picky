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

/** An artist named on the front of a release, with the id that tells apart two of one name. */
export const Leader = Schema.Struct({ artistId: PositiveInt, name: Schema.NonEmptyString });
export type Leader = typeof Leader.Type;

export const Release = Schema.Struct({
  source: ReleaseSource,
  artist: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  year: Schema.NullOr(Schema.Int),
  /** Where this pressing was released, not where the artist is from. */
  country: Schema.NullOr(Schema.String),
  label: Schema.NullOr(Schema.String),
  /** Tells apart two labels of one name. Search results and older records do not have it. */
  labelId: Schema.optionalKey(PositiveInt),
  catalogNumber: Schema.NullOr(Schema.String),
  pressing: Schema.NullOr(Schema.String),
  genres: Schema.Array(Schema.String),
  styles: Schema.Array(Schema.String),
  coverUrl: Schema.NullOr(Schema.String),
  // Search results do not have these. Records stored by older versions do not either.
  videos: Schema.Array(Video).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  credits: Schema.Array(Credit).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  leaders: Schema.Array(Leader).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});
export type Release = typeof Release.Type;

// A release keeps the words of its catalog. The helpers below say what they mean.

const NOTHING = /^[^\p{L}\p{N}]*(?:none|unknown|n\/a|no label)?[^\p{L}\p{N}]*$/iu;

/** The label, or `null` when the catalog only says that there is none. */
export const labelOf = ({ label }: Pick<Release, "label">) =>
  label === null || NOTHING.test(label) || /^not on label\b/i.test(label) ? null : label;

/** The catalog number, or `null` when the catalog only says that there is none. */
export const catalogNumberOf = ({ catalogNumber }: Pick<Release, "catalogNumber">) =>
  catalogNumber === null || NOTHING.test(catalogNumber) ? null : catalogNumber;

/**
 * A name in each of its spellings. Discogs joins the same words in another
 * language or script with an equals sign.
 */
export const spellingsOf = (name: string): readonly [string, ...ReadonlyArray<string>] => {
  const [first = name, ...others] = name
    .split(/\s+=\s+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return [first, ...others.filter((other, index) => other !== first && others.indexOf(other) === index)];
};

/** The first spelling of a name, for use inside a sentence. */
export const shortName = (name: string) => spellingsOf(name)[0];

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
  /** Genres that were named without a style, such as "jazz". A record needs one of the styles or genres. */
  genres: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  countries: Schema.Array(Schema.String),
  years: Schema.NullOr(Schema.Struct({ from: Schema.Int, to: Schema.Int })),
  /** Words for a mood, such as "late at night". No catalog has these, so what fits them is a guess. */
  moods: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** Styles, genres and countries to leave out. */
  avoid: Schema.Array(Schema.String),
  /** Look past the records everyone already wants. */
  deep: Schema.Boolean,
});
export type Reading = typeof Reading.Type;

export const DirectionText = Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(300));

/** How many votes a direction for the crate lasts. About one full crate. */
export const CRATE_VOTES = 12;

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
  /** The part of the search by meaning, or `null` when no such catalog is set up. */
  meaning: Schema.NullOr(
    Schema.Struct({
      looked: Schema.Int,
      added: Schema.Int,
      /** Why it could not be used. The search by fact stood in for it. */
      problem: Schema.NullOr(Schema.String),
    }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});
export type DigReport = typeof DigReport.Type;

/** What the running dig did so far. */
export const DigProgress = Schema.Struct({
  looked: Schema.Int,
  /** How many of them it looked up, to see the cover, the videos and the credits. */
  checked: Schema.Int,
  added: Schema.Int,
  /** Whether it is still after what the listener asked for. After that it fills up the crate, which can take a while. */
  isAnswering: Schema.Boolean,
});
export type DigProgress = typeof DigProgress.Type;

export const DigStatus = Schema.Struct({
  digging: Schema.Boolean,
  progress: Schema.NullOr(DigProgress),
  last: Schema.NullOr(DigReport),
  /** When Picky tries again by itself after a dig that failed or found nothing new. */
  nextTryAt: Schema.NullOr(Schema.DateTimeUtcFromString),
});
export type DigStatus = typeof DigStatus.Type;

/** A thread of one record: where it leads, and which likes it already runs through. */
export const Trail = Schema.Struct({
  thread: ThreadRef,
  stance: Stance,
  /** What a player is credited with here, such as "drums". `null` for other threads. */
  role: Schema.NullOr(Schema.String),
  /** Titles of other liked albums on the same thread, newest first. */
  liked: Schema.Array(Schema.String),
});
export type Trail = typeof Trail.Type;

/** A thread the listener follows, and what the crate has of it. */
export const Follow = Schema.Struct({
  thread: ThreadRef,
  /** Whether the record on top is on it. */
  here: Schema.Boolean,
  /** How many records behind the one on top are on it. */
  waiting: Schema.Int,
});
export type Follow = typeof Follow.Type;

/** Something that may speak for a mood. None of it is about the sound, because nothing here has heard it. */
export const MoodHint = Schema.Union([
  /** A search by meaning put the catalog's entry close to the listener's words. */
  Schema.TaggedStruct("Meaning", {}),
  /** At least two tags that are often on records of these moods. */
  Schema.TaggedStruct("Tags", { moods: Schema.Array(Schema.String), tags: Schema.Array(Schema.String) }),
  /** A word in the title. That is only a word, so with nothing else the mood stays unknown. */
  Schema.TaggedStruct("Title", { word: Schema.String }),
]);
export type MoodHint = typeof MoodHint.Type;

/**
 * How a record answers the direction. Facts are in the catalog. The mood never
 * is, so it has a place of its own. `byMeaning` says that a search by meaning
 * came close to the record.
 */
export const Match = Schema.Struct({
  facts: Schema.Array(Schema.String),
  /** The search that found it, when there are no facts and only that speaks for it. */
  found: Schema.NullOr(Schema.String),
  /** What there is to go by for the mood that was asked for, or `null` when that is no question here. */
  mood: Schema.NullOr(
    Schema.Struct({
      /** The best one first. */
      hints: Schema.Array(MoodHint),
      /** The moods that nothing speaks for, except perhaps a word in the title. */
      unknown: Schema.Array(Schema.String),
    }),
  ),
  byMeaning: Schema.Boolean,
});
export type Match = typeof Match.Type;

/** Whether there is enough to guess at the mood. A word in the title is not. */
export const isMoodGuessed = ({ mood }: Pick<Match, "mood">) =>
  mood !== null && mood.hints.some(({ _tag }) => _tag !== "Title");

/** A waiting record that answers the direction, so the listener can see it and go straight to it. */
export const Answer = Schema.Struct({
  albumKey: AlbumKey,
  artist: Schema.String,
  title: Schema.String,
  year: Schema.NullOr(Schema.Int),
  country: Schema.NullOr(Schema.String),
  coverUrl: Schema.NullOr(Schema.String),
  match: Match,
});
export type Answer = typeof Answer.Type;

/**
 * A record behind the one on top: `asked` when the catalog says that it answers
 * the direction, `guess` when only a search or a guess at the mood speaks for it, `followed`
 * when it is only on a followed thread, `later` when the listener put it at the
 * back, and `open` otherwise.
 */
export const Ahead = Schema.Literals(["asked", "guess", "followed", "open", "later"]);
export type Ahead = typeof Ahead.Type;

export const Crate = Schema.Struct({
  mode: Mode,
  /** The next unreviewed sleeve, or `null` when the crate is finished or empty. */
  sleeve: Schema.NullOr(Sleeve),
  /** The threads this sleeve belongs to. Those that lead back to a like come first. */
  trails: Schema.Array(Trail),
  /** The record after this one, so the page can load its cover early and say what comes. */
  next: Schema.NullOr(
    Schema.Struct({
      albumKey: AlbumKey,
      artist: Schema.String,
      title: Schema.String,
      coverUrl: Schema.NullOr(Schema.String),
    }),
  ),
  /** How the crate answers the direction and the threads the listener asked for more of. */
  steering: Schema.Struct({
    following: Schema.Array(Follow),
    /**
     * Whether the record on top answers the direction, or a followed thread when
     * no direction looks for something. It may have been there before the listener asked.
     */
    currentFits: Schema.Boolean,
    nextFits: Schema.Boolean,
    /** How many records behind the one on top fit, without those put at the back. */
    waiting: Schema.Int,
    /** How the record on top answers the direction, or `null` when it does not. */
    match: Schema.NullOr(Match),
    /** The waiting records that answer the direction, in the order they come up. */
    answers: Schema.Array(Answer),
    /** Those that answer it too, but that the listener put at the back. */
    kept: Schema.Array(Answer),
    /** Whether the catalog can be searched by meaning. Without that, a mood is guessed from tags alone. */
    hasMeaning: Schema.Boolean,
  }),
  /** The records behind the one on top, in the order they come up. */
  ahead: Schema.Array(Ahead),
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

/** A direction that no longer applies, in the listener's words. */
export const EarlierDirection = Schema.Struct({ text: DirectionText, scope: DirectionScope });
export type EarlierDirection = typeof EarlierDirection.Type;

export const Taste = Schema.Struct({
  mode: Mode,
  threads: Schema.Array(Thread),
  direction: Schema.NullOr(Direction),
  /** Directions the listener gave before this one, newest first, so they can go back to one. */
  earlier: Schema.Array(EarlierDirection),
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
