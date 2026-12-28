import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import type { AllowedOn, InputFields, PlainSchema, Surface } from "@picky/contracts";
import { Capabilities, type Capability } from "@picky/core";
import { type Context, Effect, Schema } from "effect";

const inputSchema = (schema: PlainSchema): object => {
  const { definitions, schema: root } = Schema.toJsonSchemaDocument(schema);
  return Object.keys(definitions).length === 0 ? root : { ...root, $defs: definitions };
};

const text = (value: string) => [{ type: "text" as const, text: value }];

/**
 * The listener's taste as it is now. Directions they gave before are kept for
 * them to go back to. The agent has no use for those, so no model gets them.
 */
export const readCurrentTaste = {
  ...Capabilities.readTaste,
  run: (input: Parameters<typeof Capabilities.readTaste.run>[0]) =>
    Effect.map(Capabilities.readTaste.run(input), (taste) => ({ ...taste, earlier: [] })),
};

/**
 * Turns a capability into an agent tool. A contract that does not list the
 * `agent` surface does not compile here, so the agent can never vote.
 */
export const toAgentTool = <
  Name extends string,
  Fields extends InputFields,
  Output extends PlainSchema,
  Failure extends PlainSchema & { readonly Type: { readonly message: string } },
  Allowed extends Surface,
  Requirements,
>(
  capability: Capability<Name, Fields, Output, Failure, Allowed, Requirements> & {
    readonly contract: AllowedOn<Allowed, "agent">;
  },
  services: Context.Context<Requirements>,
): ToolRegistration => {
  const { contract } = capability;
  const decodeInput = Schema.decodeUnknownEffect(contract.input);
  const encodeOutput = Schema.encodeEffect(Schema.fromJsonString(contract.output));
  return defineTool({
    name: contract.name,
    description: contract.description,
    parameters: inputSchema(contract.input),
    // A read can run again after a crash. A write would need its own request id.
    replay: contract.readOnly ? "safe" : "unsafe",
    execute: (args, _api, context) =>
      decodeInput(args).pipe(
        Effect.flatMap((input) => capability.run(input)),
        Effect.flatMap(encodeOutput),
        Effect.timeout("30 seconds"),
        Effect.match({
          onSuccess: (json) => ({ output: text(json) }),
          // Failures are plain sentences without private details, so the model may read them.
          onFailure: (failure) => ({ output: text(failure.message), isError: true }),
        }),
        (run) =>
          Effect.runPromiseWith(services)(
            run,
            context.abortSignal === undefined ? {} : { signal: context.abortSignal },
          ),
      ),
  });
};
