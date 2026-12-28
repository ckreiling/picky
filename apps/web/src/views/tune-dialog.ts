import { Direction, DirectionScope } from "@picky/contracts";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { modal } from "./dialog.ts";
import { lastingText, readingText } from "./direction.ts";

const PRESETS = [
  { label: "Japanese fusion", text: "Japanese fusion from the 70s and 80s" },
  { label: "Experimental & cosmic", text: "Krautrock and experimental records" },
  { label: "Brazilian records", text: "Brazilian samba, bossa nova and MPB" },
  { label: "Dub & roots", text: "Jamaican dub and roots reggae" },
  { label: "Deeper cuts", text: "Deeper cuts, less obvious records" },
];

const TuneMessage = UiSchema.TaggedEnum({
  TypedText: { text: Schema.String },
  ChoseScope: { scope: DirectionScope },
  ChosePreset: { text: Schema.String },
  RequestedEdit: { direction: Direction },
  Submitted: {},
  Cleared: {},
  Closed: {},
});

export const TuneEvents = UiSchema.TaggedEnum({
  Closed: {},
  /** `null` clears the direction. The page sends it, and closes the dialog when it is done. */
  Asked: { text: Schema.NullOr(Schema.String), scope: DirectionScope },
});

const fresh = { text: "", scope: "crate" } as const;

/** Tells Picky where to look next, in the listener's own words. */
export const TuneDialog = Html.component({
  name: "TuneDialog",
  props: Schema.Struct({
    open: Schema.Boolean,
    direction: Schema.NullOr(Direction),
    busy: Schema.Boolean,
    /** Whether `direction` may be an old one. Then it cannot be cleared, because that would clear the newer one. */
    behind: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    text: Schema.String,
    scope: DirectionScope,
  }),
  message: TuneMessage,
  events: TuneEvents,
}).make({
  init: () => fresh,
  update: ($, message) => {
    const steer = (text: string | null) => $.emit(TuneEvents.Asked({ text, scope: $.model.scope }));
    return TuneMessage.match(message, {
      TypedText: ({ text }) => $.evolve({ text }),
      ChoseScope: ({ scope }) => $.evolve({ scope }),
      ChosePreset: ({ text }) => steer(text),
      RequestedEdit: ({ direction: { scope, text } }) => $.evolve({ text, scope }),
      Submitted: () => ($.model.text.trim() === "" ? $.model : steer($.model.text.trim())),
      Cleared: () => steer(null),
      Closed: () => $.set(fresh).emit(TuneEvents.Closed()),
    });
  },
  view: (h, model) => {
    const { behind, busy, direction, open, problem } = h.props;
    const scope = (value: DirectionScope, label: string) =>
      h.label.key(value).children(
        h.input
          .attrs({ type: "radio", name: "scope", value })
          .checked(model.scope === value)
          .on("change", TuneMessage.ChoseScope({ scope: value })),
        label,
      );
    return modal(h, {
      open,
      label: "Tune the dig",
      onClose: TuneMessage.Closed(),
      children: [
        h.h2.key("title").children("Tune the dig"),
        h.p.key("lead").children("Where should the next records come from? Say it in your own words."),
        direction !== null &&
          h.div
            .key("now")
            .class("tune-now")
            .children(
              h.strong(`“${direction.text}”`),
              h.span(`${readingText(direction.reading)}. ${lastingText(direction)}.`),
              h.div.class("tune-ways").children(
                h.button
                  .attr("type", "button")
                  .class("link")
                  .on("click", TuneMessage.RequestedEdit({ direction }))
                  .children("Edit it"),
                h.button
                  .attr("type", "button")
                  .class("link")
                  .disabled(busy || behind)
                  .on("click", TuneMessage.Cleared())
                  .children("Clear it"),
              ),
            ),
        h.form
          .key("form")
          .on("submit", TuneMessage.Submitted())
          .children(
            h.input
              .class("field")
              .attrs({
                type: "text",
                maxlength: "300",
                "aria-label": "Direction",
                placeholder: "Italian soundtracks from the 70s, no disco",
                autocomplete: "off",
              })
              .value(model.text)
              .on("input", ({ value }) => TuneMessage.TypedText({ text: value })),
            h.fieldset
              .class("scope")
              .children(
                h.legend.class("mono").children("How long"),
                scope("crate", "The next dozen records"),
                scope("lasting", "Until I change it"),
              ),
            h.button
              .class("outlined primary")
              .attr("type", "submit")
              .disabled(busy || model.text.trim() === "")
              .children(busy ? "Turning…" : "Dig this way"),
          ),
        problem !== null && h.p.key("problem").class("problem").attr("role", "alert").children(problem),
        h.div
          .key("presets")
          .class("presets")
          .children(
            h.p.class("mono").children("Or try"),
            PRESETS.map(({ label, text }) =>
              h.button
                .key(label)
                .attr("type", "button")
                .disabled(busy)
                .on("click", TuneMessage.ChosePreset({ text }))
                .children(label),
            ),
          ),
      ],
    });
  },
});
