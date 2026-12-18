import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runAction } from "../src/action.ts";
import { renderReleaseSummary } from "../src/report.ts";

const source = { repository: "owner/repo", commit: "a".repeat(40) };
const entry = (name, mode = "stage") => ({ name, version: "1.0.0", mode, integrity: "sha512-" + "A".repeat(86) + "==" });
const header = "| Package | Version | Mode | Result |";

test("release summary renders a package table without the JSON report", () => {
  const summary = renderReleaseSummary({ schema: 1, source, status: "success", stage: "complete",
    plan: [entry("one", "direct"), entry("two")],
    results: [{ name: "old", version: "0.9.0", state: "already-published" }, { name: "one", version: "1.0.0", state: "published" }, { name: "two", version: "1.0.0", state: "staged" }] });
  const lines = summary.split("\n");
  assert.equal(lines[0], "### Releaseway npm release");
  assert.match(summary, /Status: success/);
  assert.match(summary, /Stage: complete/);
  assert.ok(summary.includes("`owner/repo@aaaaaaa`"));
  const start = lines.indexOf(header);
  assert.ok(start > 0);
  assert.deepEqual(lines.slice(start + 2, start + 5), [
    "| `old` | `0.9.0` | - | already-published |",
    "| `one` | `1.0.0` | direct | published |",
    "| `two` | `1.0.0` | stage | staged |",
  ]);
  for (const forbidden of ["```json", "integrity", "sha512-", "Failed package:", "diagnostics-path"]) assert.equal(summary.includes(forbidden), false, forbidden);
  assert.match(summary, /Full JSON report: `report-path` output\./);
});

test("release summary separates completed, failed and not completed packages", () => {
  const summary = renderReleaseSummary({ schema: 1, source, status: "failed", stage: "publish",
    plan: [entry("one"), entry("two"), entry("three")],
    results: [{ name: "one", version: "1.0.0", state: "staged" }], failedPackage: { name: "two", version: "1.0.0" } });
  assert.ok(summary.includes("Status: failed; Stage: publish"));
  assert.ok(summary.includes("Failed package: `two@1.0.0`"));
  assert.ok(summary.includes("| `one` | `1.0.0` | stage | staged |"));
  assert.ok(summary.includes("| `two` | `1.0.0` | stage | failed |"));
  assert.ok(summary.includes("| `three` | `1.0.0` | stage | not completed |"));
  assert.ok(summary.includes("Inspect `diagnostics-path` or `execution-report-path` for the failing phase and remote state."));

  const prepare = renderReleaseSummary({ schema: 1, source, status: "failed", stage: "prepare", plan: [], results: [] });
  assert.ok(prepare.includes("No release plan was prepared."));
  assert.equal(prepare.includes(header), false);
});

test("release summary keeps user-derived names inside one escaped table row", () => {
  const name = "a|b\nc`d<img src=x>[x](y)";
  const summary = renderReleaseSummary({ schema: 1, source, status: "failed", stage: "publish",
    plan: [entry(name)], results: [], failedPackage: { name, version: "1.0.0" } });
  const lines = summary.split("\n");
  const rows = lines.filter(line => line.startsWith("| `a"));
  assert.equal(rows.length, 1);
  const row = rows[0];
  const pipes = text => text.replace(/\\\|/g, "").split("|").length - 1;
  assert.equal(pipes(row), pipes(header));
  const cell = row.split(/(?<!\\)\|/)[1].trim();
  assert.equal(cell, "`a\\|b\\nc\\u0060d<img src=x>[x](y)`");
  assert.equal(cell.slice(1, -1).includes("`"), false);
  assert.equal(lines.some(line => line.startsWith("c")), false);
  const failedLine = lines.find(line => line.startsWith("Failed package: "));
  assert.equal(failedLine, "Failed package: `a\\|b\\nc\\u0060d<img src=x>[x](y)@1.0.0`");
});

test("reports survive cleanup and preserve partial results without secret or subprocess data", async () => {
  const root = await mkdtemp(join(tmpdir(), "releaseway-report-test-"));
  const sentinel = "SECRET_SENTINEL_TOKEN_OIDC";
  try {
    for (const completed of [0, 1, 2]) {
      const writes = [];
      const summary = join(root, `summary-${completed}.md`);
      const work = runAction({
        actionPath: "/action",
        env: { RUNNER_TEMP: root, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: "/output", GITHUB_WORKSPACE: "/workspace", GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: "a".repeat(40), NODE_AUTH_TOKEN: sentinel, ACTIONS_ID_TOKEN_REQUEST_TOKEN: sentinel },
        appendOutput(_path, data) { writes.push(data); },
        release: async (_context, dependencies) => {
          const plan = ["one", "two"].map((name) => ({ name, version: "1.0.0", mode: "stage", integrity: "sha512-fixed" }));
          dependencies.onProgress({ kind: "plan", plan, alreadyPublished: [] });
          for (let index = 0; index < 2; index++) {
            dependencies.onProgress({ kind: "publishing", name: plan[index].name, version: "1.0.0" });
            if (index === completed) {
              dependencies.onProgress({ kind: "failed", name: plan[index].name, version: "1.0.0", phase: "publish", code: "PUBLISH_FAILED", remoteState: "unknown" });
              throw new Error("subprocess output " + sentinel);
            }
            dependencies.onProgress({ kind: "completed", result: { name: plan[index].name, version: "1.0.0", state: "staged", token: sentinel } });
          }
          return plan.map(({ name, version }) => ({ name, version, state: "staged" }));
        },
      });
      if (completed < 2) await assert.rejects(work, /subprocess output/);
      else await work;
      const output = writes.find((line) => line.startsWith("report-path="));
      assert.ok(output);
      const text = await readFile(output.slice("report-path=".length).trim(), "utf8");
      assert.equal(text.includes(sentinel), false);
      assert.equal(text.includes("subprocess"), false);
      const report = JSON.parse(text);
      assert.equal(report.results.length, completed);
      assert.equal(report.plan.length, 2);
      assert.equal(report.status, completed === 2 ? "success" : "failed");
      if (completed < 2) assert.equal(report.failedPackage.name, completed === 0 ? "one" : "two");
      const summaryText = await readFile(summary, "utf8");
      assert.equal(summaryText.includes(sentinel), false);
      assert.equal(summaryText.includes("subprocess"), false);
      assert.match(summaryText, /^### Releaseway npm release$/m);
      assert.ok(summaryText.includes("| Package | Version | Mode | Result |"));
      assert.equal(summaryText.includes("```json"), false);
      if (completed < 2) assert.ok(summaryText.includes(`| \`${completed === 0 ? "one" : "two"}\` | \`1.0.0\` | stage | failed |`));
      assert.equal(writes.some((line) => line.startsWith("packages=")), completed === 2);
    }
    let path;
    await assert.rejects(runAction({ actionPath: "/action", env: { RUNNER_TEMP: root, GITHUB_OUTPUT: "/output", GITHUB_WORKSPACE: "/workspace", GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: "a".repeat(40) }, appendOutput(_output, data) { if (data.startsWith("report-path=")) path = data.slice("report-path=".length).trim(); }, release: async () => { throw new Error("prepare " + sentinel); } }), /prepare/);
    const report = JSON.parse(await readFile(path, "utf8"));
    assert.equal(report.stage, "prepare");
    assert.deepEqual(report.plan, []);
    assert.deepEqual(report.results, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
