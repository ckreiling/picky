import "./app.css";

import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import { AppRoute } from "./routes.ts";
import { Api } from "./services/api.ts";
import { App } from "./views/app.ts";

const Main = Layer.suspend(() => {
  const container = document.getElementById("app");
  return container === null
    ? Layer.effectDiscard(Effect.die("The page has no #app element"))
    : BrowserHost.mount(App, Router.props(AppRoute), container);
}).pipe(Layer.provide([Api.layer, BrowserRouter.layerHash({ routes: AppRoute })]));

// The names of hundreds of font pieces. The page shows up before they are here.
const loadScripts = Effect.promise(() => import("./fonts.css")).pipe(Effect.ignoreCause);

Effect.all([Layer.launch(Main), loadScripts], { concurrency: "unbounded" }).pipe(Effect.runFork);
