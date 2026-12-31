// Stand-in for `gh` (Orbit runs `node gh.mjs gh <args...>` when ORBIT_TEST_GH_SHIM points here).
// `gh pr view <branch> --json ...` answers from <ORBIT_TEST_GH_DIR>/<branch with / as __>.json when that file
// exists (a test "opens a PR" by writing it); everything else is passed through to the real `gh`, so steps
// that expect gh's normal behaviour (no remote, not logged in) keep seeing it. ASCII only.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(3);
const dir = process.env.ORBIT_TEST_GH_DIR;

if (dir && args[0] === "pr" && args[1] === "view" && args[2]) {
  const file = path.join(dir, `${args[2].replace(/[\\/]/g, "__")}.json`);
  if (fs.existsSync(file)) {
    process.stdout.write(fs.readFileSync(file, "utf8"));
    process.exit(0);
  }
}

const real = spawnSync("gh", args, { stdio: "inherit", windowsHide: true });
if (real.error) {
  process.stderr.write(`gh: ${real.error.message}\n`);
  process.exit(127);
}
process.exit(real.status ?? 1);
