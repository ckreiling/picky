import { Route } from "effect/ui";

/** The pages. They live after the `#`, so the service only ever serves one file. */
export const AppRoute = Route.union({
  Dig: Route.make("/"),
  Likes: Route.make("/likes"),
  Taste: Route.make("/taste"),
  NotFound: Route.make("/*"),
});
