/** The web app's build output, relative to this file and not to the caller. */
export const WEB_ROOT = Bun.fileURLToPath(new URL("../../web/dist", import.meta.url));
