import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { openCrate, serviceStatus } from "./capabilities.ts";
import type { AllowedOn, Contract, InputFields, PlainSchema, Surface } from "./contract.ts";

/** The response schemas of a capability that allows HTTP. */
const answersOf = <Output extends PlainSchema, Failure extends PlainSchema, Allowed extends Surface>(
  contract: Contract<string, InputFields, Output, Failure, Allowed> & AllowedOn<Allowed, "http">,
): { readonly success: Output; readonly error: Failure } => ({
  success: contract.output,
  error: contract.failure,
});

/** The read-only JSON API, for health checks and scripts. */
export const PickyHttpApi = HttpApi.make("PickyHttpApi").add(
  HttpApiGroup.make("picky").add(
    HttpApiEndpoint.get(serviceStatus.name, "/api/status", answersOf(serviceStatus)),
    HttpApiEndpoint.get(openCrate.name, "/api/crate", answersOf(openCrate)),
  ),
);
