import type { Contract, InputFields, PlainSchema, Surface } from "@picky/contracts";
import { Effect } from "effect";

export interface Capability<
  Name extends string,
  Fields extends InputFields,
  Output extends PlainSchema,
  Failure extends PlainSchema,
  Allowed extends Surface,
  Requirements,
> {
  readonly contract: Contract<Name, Fields, Output, Failure, Allowed>;
  readonly run: (
    input: Contract<Name, Fields, Output, Failure, Allowed>["input"]["Type"],
  ) => Effect.Effect<Output["Type"], Failure["Type"], Requirements>;
}

/** Binds a contract to its one handler. Every surface runs this same handler. */
export const implement = <
  Name extends string,
  Fields extends InputFields,
  Output extends PlainSchema,
  Failure extends PlainSchema,
  Allowed extends Surface,
  Requirements,
>(
  contract: Contract<Name, Fields, Output, Failure, Allowed>,
  handler: Capability<Name, Fields, Output, Failure, Allowed, Requirements>["run"],
): Capability<Name, Fields, Output, Failure, Allowed, Requirements> => ({
  contract,
  run: (input) => handler(input).pipe(Effect.withSpan(`Picky.${contract.name}`)),
});
