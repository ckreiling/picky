import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxResponseFactory,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { Crate, openCrate } from "@picky/contracts";
import { Effect, Option, Schema } from "effect";

import type { AgentModel } from "./model.ts";

const readCrate = Schema.decodeUnknownOption(Schema.fromJsonString(Crate));

const describe = (toolText: string) =>
  Option.match(readCrate(toolText), {
    onNone: () => "I could not read the crate.",
    onSome: ({ remaining, sleeve }) =>
      sleeve === null
        ? "The crate is empty."
        : `Next in the crate: ${sleeve.release.title} by ${sleeve.release.artist}. ${remaining} left.`,
  });

/**
 * A stand-in for a model, for fixture mode, tests and CI. It costs nothing and
 * always does the same: open the crate with the real tool, then describe it.
 */
export const makeScriptedModel = (): AgentModel & { readonly requests: () => number } => {
  const faux = fauxProvider({ provider: "picky-scripted", models: [{ id: "scripted" }] });
  const answer: FauxResponseFactory = ({ messages }) => {
    // Each answer queues the next one, so the script never runs out.
    faux.appendResponses([answer]);
    const last = messages.at(-1);
    if (last?.role !== "toolResult") {
      return fauxAssistantMessage([fauxToolCall(openCrate.name, {})], { stopReason: "toolUse" });
    }
    const text = last.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    return fauxAssistantMessage([fauxText(`${describe(text)} (Scripted answer: no model was called.)`)]);
  };
  faux.setResponses([answer]);
  return {
    inference: "scripted",
    provider: faux.provider,
    model: faux.getModel(),
    ready: Effect.void,
    requests: () => faux.state.callCount,
  };
};
