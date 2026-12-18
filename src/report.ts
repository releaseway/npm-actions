import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PackageResult } from "./orchestrate.ts";
import type { ArtifactProgress } from "./artifacts/progress.ts";
import type { ActivityEvent } from "./progress.ts";
import type { ReleaseErrorCode, RemoteState } from "./release-error.ts";

export interface ReleasePlanEntry {
  name: string;
  version: string;
  mode: "direct" | "stage";
  integrity: string;
}

export type ReleaseProgress =
  | ActivityEvent
  | { kind: "selected"; packages: readonly { name: string; version: string }[] }
  | { kind: "submission"; name: string; version: string; state: "started" | "accepted" }
  | { kind: "deferred"; name: string; version: string }
  | { kind: "failed"; name: string; version: string; phase: "pack" | "publish" | "verify"; code: ReleaseErrorCode; remoteState: RemoteState }
  | { kind: "artifact-verification"; event: ArtifactProgress }
  | { kind: "selection"; tag: string; version: string }
  | { kind: "phase"; phase: "resolve" | "pack" | "publish" | "verify" }
  | { kind: "plan"; plan: readonly ReleasePlanEntry[]; alreadyPublished: readonly PackageResult[] }
  | { kind: "publishing"; name: string; version: string }
  | { kind: "completed"; result: PackageResult };

export interface ReleaseReport {
  schema: 1;
  source: { repository: string; commit: string };
  status: "running" | "success" | "failed";
  stage: "prepare" | "publish" | "complete";
  plan: ReleasePlanEntry[];
  results: PackageResult[];
  failedPackage?: { name: string; version: string };
}

export function updateReport(report: ReleaseReport, event: ReleaseProgress): void {
  if (event.kind === "plan") {
    report.plan = event.plan.map(({ name, version, mode, integrity }) => ({ name, version, mode, integrity }));
    report.results = event.alreadyPublished.map(({ name, version, state }) => ({ name, version, state }));
  } else if (event.kind === "publishing") {
    report.stage = "publish";
  } else if (event.kind === "failed") {
    report.failedPackage ??= { name: event.name, version: event.version };
  } else if (event.kind === "completed") {
    const { name, version, state } = event.result;
    report.results.push({ name, version, state });
    const order = new Map(report.plan.map((entry, index) => [entry.name, index]));
    report.results.sort((a, b) => {
      const ai = order.get(a.name), bi = order.get(b.name);
      if (ai === undefined && bi === undefined) return a.name.localeCompare(b.name);
      if (ai === undefined) return -1;
      if (bi === undefined) return 1;
      return ai - bi;
    });
  }
}

/** Inline code span for user-derived text: no raw newline, backtick or unescaped table pipe survives. */
function code(value: string): string {
  return "`" + JSON.stringify(value).slice(1, -1).replace(/`/g, "\\u0060").replace(/\|/g, "\\|") + "`";
}

/** Markdown job summary derived only from the release report; the full JSON stays at `report-path`. */
export function renderReleaseSummary(report: ReleaseReport): string {
  const { repository, commit } = report.source;
  const lines = ["### Releaseway npm release", "",
    `Status: ${report.status}; Stage: ${report.stage}; Source: ${code(`${repository}@${commit.slice(0, 7)}`)}`, ""];
  const failed = report.status === "failed";
  if (failed && report.failedPackage) {
    lines.push(`Failed package: ${code(`${report.failedPackage.name}@${report.failedPackage.version}`)}`, "");
  }
  const planNames = new Set(report.plan.map(entry => entry.name));
  const rows = report.results.filter(result => !planNames.has(result.name))
    .map(result => [result.name, result.version, "-", result.state]);
  for (const entry of report.plan) {
    const result = report.results.find(item => item.name === entry.name && item.version === entry.version);
    const failedEntry = report.failedPackage?.name === entry.name && report.failedPackage.version === entry.version;
    rows.push([entry.name, entry.version, entry.mode, result?.state ?? (failedEntry ? "failed" : "not completed")]);
  }
  if (rows.length === 0) lines.push("No release plan was prepared.", "");
  else {
    lines.push("| Package | Version | Mode | Result |", "| --- | --- | --- | --- |");
    for (const [name, version, mode, result] of rows) lines.push(`| ${code(name)} | ${code(version)} | ${mode} | ${result} |`);
    lines.push("");
  }
  if (failed) lines.push("Inspect `diagnostics-path` or `execution-report-path` for the failing phase and remote state.", "");
  lines.push("Full JSON report: `report-path` output.");
  return lines.join("\n") + "\n";
}

/** Persist only fixed metadata fields; errors, command output and environment stay outside. */
export async function writeReleaseReport(report: ReleaseReport, env: NodeJS.ProcessEnv): Promise<string> {
  const base = resolve(env.RUNNER_TEMP ?? tmpdir());
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, "releaseway-npm-report-"));
  const path = join(directory, "report.json");
  await writeFile(path, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, renderReleaseSummary(report));
  return path;
}
