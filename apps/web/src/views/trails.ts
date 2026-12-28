import type { Stance, ThreadRef, Trail } from "@picky/contracts";
import { shortName } from "@picky/contracts";
import type { Html } from "effect/ui/html";

import { stanceText } from "./facts.ts";

const MOST_SHOWN = 3;

/**
 * The people and the label most worth following from here. Those that already
 * run through a like come first, and the label gets a place if there is one.
 */
export const rabbitHoles = (trails: ReadonlyArray<Trail>): ReadonlyArray<Trail> => {
  const players = trails.filter(({ thread }) => thread.kind === "player");
  const labels = trails.filter(({ thread }) => thread.kind === "label");
  const linked = [...players, ...labels].filter(({ liked }) => liked.length > 0);
  const chosen = new Set([...linked.slice(0, MOST_SHOWN), ...players.slice(0, 2), ...labels, ...players]);
  const shown = new Set([...chosen].slice(0, MOST_SHOWN));
  return trails.filter((trail) => shown.has(trail));
};

const mark = (stance: Stance) => (stance === "auto" ? "+" : stance === "more" ? "✓" : stanceText[stance]);

const leadsTo = ({ liked, role, thread }: Trail) => {
  const [title, ...others] = liked;
  const here = thread.kind === "label" ? "The label" : (role ?? "On this record");
  if (title === undefined) return here;
  const more = others.length === 0 ? "" : ` and ${others.length} more`;
  return `${here} · also ${thread.kind === "label" ? "put out" : "on"} ${shortName(title)}${more}, which you liked`;
};

type Toggle<M> = (thread: ThreadRef, stance: Stance) => M;
/** One press asks for more, the next leaves it to the votes again. */
const toggled = (stance: Stance): Stance => (stance === "auto" ? "more" : "auto");

/** What a button says and does. Turned down or paused is not the same as pressed. */
const spoken = (
  { stance, thread: { name } }: Trail,
  verb: string,
): { readonly "aria-label": string; readonly "aria-pressed"?: "true" | "false" } => {
  if (stance === "auto") return { "aria-label": `${verb} ${name}`, "aria-pressed": "false" };
  if (stance === "more") return { "aria-label": `${verb} ${name}`, "aria-pressed": "true" };
  return { "aria-label": `${name}: ${stanceText[stance]}. Leave it to your votes again` };
};

/** Ways on from a record, each with what it has to do with it. */
export const holeButtons = <M>(h: Html.H<M>, trails: ReadonlyArray<Trail>, onToggle: Toggle<M>) =>
  trails.map((trail) => {
    const { stance, thread } = trail;
    return h.li.key(thread.id).children(
      h.button
        .class(stance === "auto" ? "hole" : "hole chosen")
        .attrs({
          type: "button",
          ...spoken(trail, "Follow"),
          title: stance === "auto" ? `Dig for more with ${thread.name}` : "Leave it to your votes again",
        })
        .on("click", onToggle(thread, toggled(stance)))
        .children(
          h.span
            .class("hole-text")
            .children(
              h.strong.attr("dir", "auto").children(thread.name),
              h.span.class("hole-why").children(leadsTo(trail)),
            ),
          h.span
            .class("chip-mark")
            .children(stance === "auto" ? "Follow" : stance === "more" ? "✓ Following" : mark(stance)),
        ),
    );
  });

export const trailChips = <M>(h: Html.H<M>, trails: ReadonlyArray<Trail>, onToggle: Toggle<M>) =>
  trails.map((trail) => {
    const { stance, thread } = trail;
    return h.button
      .key(thread.id)
      .class(stance === "auto" ? "chip" : "chip chosen")
      .attrs({
        type: "button",
        ...spoken(trail, "More"),
        title: stance === "auto" ? `Ask for more ${thread.name}` : `Leave ${thread.name} to your votes`,
      })
      .on("click", onToggle(thread, toggled(stance)))
      .children(
        h.span.attr("dir", "auto").children(thread.name),
        h.span.class("chip-mark").children(mark(stance)),
      );
  });
