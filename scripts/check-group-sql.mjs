import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
if (
  process.env.CI !== "true" ||
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.CUSCO_DB_TEST_DISPOSABLE !== "yes" ||
  process.env.PGDATABASE !== "cusco_test" ||
  !["127.0.0.1", "localhost", "::1"].includes(process.env.PGHOST ?? "")
)
  throw new Error(
    "Group SQL tests require the existing disposable CI database.",
  );
const source = readFileSync(
  new URL("../db/tests/group-settlements.sql", import.meta.url),
  "utf8",
);
const cases = source.split(/^begin;\s*$/m).slice(1);
if (
  cases.length !== 7 ||
  cases.some(
    (test) => !/^rollback;\s*$/m.test(test) || /^commit;\s*$/m.test(test),
  )
)
  throw new Error(
    "Group SQL scenarios must be seven independent rollback transactions.",
  );
let failed = false;
for (const [index, test] of cases.entries()) {
  console.log(`Group SQL scenario ${index + 1}/${cases.length}`);
  const result = spawnSync(
    "psql",
    ["-X", "--no-password", "-v", "ON_ERROR_STOP=1"],
    {
      input: `\\set ON_ERROR_STOP on\nbegin;\n${test}`,
      stdio: ["pipe", "inherit", "inherit"],
      encoding: "utf8",
    },
  );
  if (result.status !== 0 || result.error) failed = true;
}
process.exitCode = failed ? 1 : 0;
