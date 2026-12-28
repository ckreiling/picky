import type { Release, Sleeve } from "@picky/contracts";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Collapsible } from "effect/ui/kit";

import { sleeve } from "./sleeve.ts";

const known = (parts: ReadonlyArray<string | number | null>) =>
  parts.filter((part) => part !== null && part !== "").join(" · ");

/** Discogs asks for a link back. Invented records have nowhere to link to. */
const discogsUrl = ({ source }: Release) =>
  source._tag === "Discogs" ? `https://www.discogs.com/release/${source.releaseId}` : undefined;

/** One record: its sleeve, its facts, and why it is in the crate. */
export const record = <M>(
  h: Html.H<M>,
  options: {
    readonly sleeve: Sleeve;
    readonly evidenceOpen: boolean;
    readonly onToggleEvidence: (open: boolean) => M;
    readonly controls: View.Input<M>;
  },
) => {
  const { evidence, note, release } = options.sleeve;
  const link = discogsUrl(release);
  return h.article
    .class("record")
    .attr("aria-labelledby", "record-title")
    .children(
      sleeve(h, release),
      h.div.class("info").children(
        h.p
          .class("facts")
          .children(known([release.year, release.country, release.label, release.catalogNumber])),
        h.h1.attr("id", "record-title").children(release.title),
        h.p.class("artist").children(release.artist),
        h.ul
          .class("styles")
          .attr("aria-label", "Styles")
          .children(release.styles.map((style) => h.li.key(style).children(style))),
        h.div.class("note").children(
          h.p.class("note-label").children("Picky's note"),
          h.p(note),
          Collapsible(h, {
            key: "evidence",
            props: { open: options.evidenceOpen },
            onEmit: { Toggled: ({ open }) => options.onToggleEvidence(open), Settled: () => undefined },
            view: (parts) =>
              parts
                .root(h.div.class("evidence"))
                .children(
                  parts.trigger(h.button.class("evidence-toggle")).children("Why this record"),
                  parts
                    .panel(h.div.class("evidence-panel"))
                    ?.children(
                      h.ul(evidence.map((fact) => h.li.key(fact).children(fact))),
                      link !== undefined &&
                        h.a
                          .attrs({ href: link, target: "_blank", rel: "noopener noreferrer" })
                          .children("See it on Discogs"),
                    ),
                ),
          }),
        ),
        options.controls,
      ),
    );
};
