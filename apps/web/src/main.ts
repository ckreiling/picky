import "./app.css";

import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import { Api } from "./services/api.ts";
import { CratePage } from "./views/crate-page.ts";

const Main = Layer.suspend(() => {
  const container = document.getElementById("app");
  return container === null
    ? Layer.effectDiscard(Effect.die("The page has no #app element"))
    : BrowserHost.mount(CratePage, {}, container);
}).pipe(Layer.provide(Api.layer));

Layer.launch(Main).pipe(Effect.runFork);
