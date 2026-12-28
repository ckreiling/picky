import type { Lane, Release, Sleeve, Stance, ThreadRef } from "@picky/contracts";
import type { Html } from "effect/ui/html";

export const joined = (parts: ReadonlyArray<string | number | null>) =>
  parts.filter((part) => part !== null && part !== "").join("  ·  ");

export const pressingOf = ({ catalogNumber, country, label, year }: Release) =>
  joined([country, year, label, catalogNumber]);

/** Where the idea for a record came from, in the listener's terms. */
export const laneText: Record<Lane, string> = {
  start: "A place to start",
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

/** What happens next, said once the listener steered a thread. */
export const stanceNotice = ({ name }: ThreadRef, stance: Stance) =>
  ({
    auto: `${name} is back to following your votes.`,
    more: `More ${name} from the next record on.`,
    explore: `Picky will look around ${name}.`,
    less: `Less ${name} from the next record on.`,
    pause: `${name} is paused.`,
  })[stance];

/** The reasons behind a note, and where they can be checked. */
export const evidenceList = <M>(h: Html.H<M>, { evidence }: Sleeve) =>
  h.ul.class("evidence-list").children(evidence.map((fact) => h.li.key(fact).children(fact)));

/** Says what just happened, for a moment on screen and at once to a screen reader. */
export const notice = <M>(h: Html.H<M>, text: string) =>
  h.p
    .class("notice")
    .attr("role", "status")
    .children(text !== "" && h.span.key(text).children(text));
