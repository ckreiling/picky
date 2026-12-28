import type { Schema } from "effect";

/** Every way a capability can be reached. A contract names the ones it allows. */
export type Surface = "agent" | "cli" | "http" | "rpc";

/** A schema whose codec needs no services, so every surface can run it. */
export type PlainSchema = Schema.Top & {
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};

export type InputFields = Readonly<Record<string, PlainSchema>>;

export interface Contract<
  Name extends string,
  Fields extends InputFields,
  Output extends PlainSchema,
  Failure extends PlainSchema,
  Allowed extends Surface,
> {
  readonly name: Name;
  readonly description: string;
  /** Read-only capabilities are safe to repeat after a crash or a lost reply. */
  readonly readOnly: boolean;
  readonly surfaces: ReadonlyArray<Allowed>;
  readonly input: Schema.Struct<Fields>;
  readonly output: Output;
  readonly failure: Failure;
}

/**
 * Rejects, at compile time, projecting a contract onto a surface it does not
 * list. This is what keeps votes away from the agent.
 */
export type AllowedOn<Allowed extends Surface, Wanted extends Surface> = Wanted extends Allowed
  ? unknown
  : { readonly "this contract does not allow the surface": Wanted };

/** Defines a capability once: name, schemas, typed failure and surfaces. No handler. */
export const defineContract = <
  const Name extends string,
  Fields extends InputFields,
  Output extends PlainSchema,
  Failure extends PlainSchema,
  const Allowed extends Surface,
>(
  name: Name,
  definition: Omit<Contract<Name, Fields, Output, Failure, Allowed>, "name">,
): Contract<Name, Fields, Output, Failure, Allowed> => ({ name, ...definition });
