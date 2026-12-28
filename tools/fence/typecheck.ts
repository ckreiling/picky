// @effect-diagnostics asyncFunction:off -- The fence stays plain, so it still runs when Effect code is broken.
import { Glob, spawn } from "bun";

// Type checks every package with the Effect-aware compiler, at the same time.
// Usage: bun tools/fence/typecheck.ts [tsconfig ...]

const chosen = process.argv.slice(2);
const projects =
  chosen.length > 0
    ? chosen
    : ["tsconfig.json", ...new Glob("{packages,apps}/*/tsconfig.json").scanSync({ cwd: "." })];

const results = await Promise.all(
  projects.map(async (project) => {
    const child = spawn(["bunx", "--bun", "effect-tsgo", "tsc", "--pretty", "false", "-p", project], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    // A diagnostic counts even if the compiler still exits with 0.
    const text = `${out}${error}`.trim();
    return { failed: code !== 0 || text !== "", project, text };
  }),
);

for (const { failed, project, text } of results) {
  process.stdout.write(failed ? `FAIL ${project}\n${text}\n` : `ok   ${project}\n`);
}
process.exitCode = results.some(({ failed }) => failed) ? 1 : 0;
