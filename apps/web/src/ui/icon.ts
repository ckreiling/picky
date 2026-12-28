import type { Html } from "effect/ui/html";

const paths = {
  like: "M12 20 4.2 12.3a4.9 4.9 0 0 1 0-7 5 5 0 0 1 7 0l.8.8.8-.8a5 5 0 0 1 7 0 4.9 4.9 0 0 1 0 7Z",
  pass: "M6 6l12 12M18 6 6 18",
  undo: "M4 5v6h6M4.6 11A8 8 0 1 1 6 17.3",
} as const;

export type IconName = keyof typeof paths;

/** A decorative icon. The control around it carries the name. */
export const icon = <M>(h: Html.H<M>, name: IconName) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", "aria-hidden": "true" })
    .class(`icon icon-${name}`)
    .children(h.path.attrs({ d: paths[name] }));
