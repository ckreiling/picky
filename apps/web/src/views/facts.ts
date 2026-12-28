import {
  catalogNumberOf,
  labelOf,
  type Lane,
  type Release,
  type Sleeve,
  type Stance,
  type ThreadRef,
} from "@picky/contracts";
import type { Html } from "effect/ui/html";

export const joined = (parts: ReadonlyArray<string | number | null>) =>
  parts.filter((part) => part !== null && part !== "").join("  ·  ");

/** What is known about the pressing. The catalog's own words for "nothing" are left out. */
export const pressingOf = (release: Release) =>
  joined([release.country, release.year, labelOf(release), catalogNumberOf(release)]);

/** Where the idea for a record came from, in the listener's terms. */
export const laneText: Record<Lane, string> = {
  start: "From the opening crate",
  asked: "You asked",
  close: "Close to a like",
  "side-step": "A side step",
  wildcard: "A wildcard",
};

export const stanceText: Record<Stance, string> = {
  auto: "Auto",
  more: "More",
  explore: "Explore",
  less: "Less",
  pause: "Pause",
};

/** What happens next, said once the listener chose a direction or cleared it. */
export const turnedText = (text: string | null) =>
  text === null ? "Back to a little of everything." : "Turned that way.";

/** What happens next, said once the listener steered a thread. */
export const stanceNotice = ({ name }: ThreadRef, stance: Stance) =>
  ({
    auto: `${name} is back to following your votes.`,
    more: `Following ${name}, until you stop.`,
    explore: `Picky will look around ${name}.`,
    less: `Less ${name} from now on.`,
    pause: `${name} is paused.`,
  })[stance];

/** The reasons behind a note, and where they can be checked. */
export const evidenceList = <M>(h: Html.H<M>, { evidence }: Sleeve) =>
  h.ul
    .class("evidence-list")
    .children(evidence.map((fact) => h.li.key(fact).attr("dir", "auto").children(fact)));

/** Says what just happened, on screen and to a screen reader. */
export const notice = <M>(h: Html.H<M>, text: string) =>
  h.p
    .class("notice")
    .attr("role", "status")
    .children(text !== "" && h.span.key(text).children(text));
