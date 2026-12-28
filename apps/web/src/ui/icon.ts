import type { Html } from "effect/ui/html";

const paths = {
  like: ["M12 21 3 12C-3 4 7 0 12 6c5-6 15-2 9 6Z"],
  pass: ["M5 5l14 14M5 19 19 5"],
  undo: ["M4 11a8 8 0 1 1 2 7M4 4v7h7"],
  later: ["M12 5v12M6 12l6 6 6-6M5 21h14"],
  tune: [
    "M3 7h5m4 0h9M3 17h10m4 0h4",
    "M7.8 7a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0M12.8 17a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0",
  ],
  watch: ["M6 4h12a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H6a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5Zm4 4v8l6-4Z"],
  check: ["M4 12.5 9.5 18 20 6.5"],
  browse: ["M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"],
  close: ["M6 6l12 12M18 6 6 18"],
} as const;

export type IconName = keyof typeof paths;

/** A decorative icon. The control around it carries the name. */
export const icon = <M>(h: Html.H<M>, name: IconName) =>
  h.svg
    .attrs({ viewBox: "0 0 24 24", "aria-hidden": "true" })
    .class(`icon icon-${name}`)
    .children(paths[name].map((d) => h.path.key(d).attrs({ d })));
