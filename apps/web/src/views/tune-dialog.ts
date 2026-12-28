import { Direction, DirectionScope } from "@picky/contracts";
import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SteerDig } from "../commands/steer-dig.ts";
import { failureText } from "../services/api.ts";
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
  Steered: { direction: Schema.NullOr(Direction), before: Schema.NullOr(Direction) },
  Failed: { reason: Schema.String },
});

export const TuneEvents = UiSchema.TaggedEnum({
  Closed: {},
  /** `before` is the direction it replaced, so that the change can be undone. */
  Steered: { notice: Schema.String, before: Schema.NullOr(Direction) },
});

const fresh = { text: "", scope: "crate", problem: null } as const;

/** Tells Picky where to look next, in the listener's own words. */
export const TuneDialog = Html.component({
  name: "TuneDialog",
  props: Schema.Struct({ open: Schema.Boolean, direction: Schema.NullOr(Direction) }),
  model: Schema.Struct({
    text: Schema.String,
    scope: DirectionScope,
    problem: Schema.NullOr(Schema.String),
  }),
  message: TuneMessage,
  events: TuneEvents,
})
  .make({
    init: () => fresh,
    update: ($, message) => {
      const steer = (text: string | null) => {
        const before = $.props.direction;
        return $.evolve({ problem: null }).run(
          SteerDig.make({ text, scope: $.model.scope }).pipe(
            Command.match({
              onSuccess: ({ direction }) => TuneMessage.Steered({ direction, before }),
              onFailure: (error) => TuneMessage.Failed({ reason: failureText(error) }),
            }),
            Command.afterRefetch("5 seconds"),
          ),
        );
      };
      return TuneMessage.match(message, {
        TypedText: ({ text }) => $.evolve({ text }),
        ChoseScope: ({ scope }) => $.evolve({ scope }),
        ChosePreset: ({ text }) => steer(text),
        RequestedEdit: ({ direction: { scope, text } }) => $.evolve({ text, scope }),
        Submitted: () => ($.model.text.trim() === "" ? $.model : steer($.model.text.trim())),
        Cleared: () => steer(null),
        Closed: () => $.set(fresh).emit(TuneEvents.Closed()),
        Steered: ({ before, direction }) =>
          $.set(fresh).emit(
            TuneEvents.Steered({
              notice: direction === null ? "Back to a little of everything." : "Turned that way.",
              before,
            }),
          ),
        Failed: ({ reason }) => $.evolve({ problem: reason }),
      });
    },
    view: (h, model) => {
      const { direction, open } = h.props;
      const busy = h.isRunning(SteerDig);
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
                h.div
                  .class("tune-ways")
                  .children(
                    h.button
                      .attr("type", "button")
                      .class("link")
                      .on("click", TuneMessage.RequestedEdit({ direction }))
                      .children("Edit it"),
                    h.button
                      .attr("type", "button")
                      .class("link")
                      .disabled(busy)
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
          model.problem !== null &&
            h.p.key("problem").class("problem").attr("role", "alert").children(model.problem),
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
  })
  .pipe(Component.provide(SteerDig.layer));
