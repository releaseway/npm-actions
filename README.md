# releaseway/npm-actions

Publish unpublished npm versions from GitHub Actions with registry-first planning,
verified artifacts, and npm Trusted Publishing.

`releaseway/npm-actions` discovers publishable package identities and looks up every
exact `name@version` in npm before preparing build tools. Already-public versions are
reported without packaging. Only unpublished versions are packed, validated, and
submitted through `npm publish` or `npm stage publish`.

The action works without inputs. npm package metadata stays in `package.json`;
Releaseway-only policy lives in `.github/npm/packages.yml` when additional policy is
needed. Optional `release-commit` connects publication to a marker commit prepared
earlier in the same workflow.

<a id="version"></a>

## Choose a release

Select a release from [Releases](https://github.com/releaseway/npm-actions/releases)
and pin its full commit SHA. Replace `<npm-actions-sha>`, `<checkout-sha>` and
`<upload-artifact-sha>` before saving workflow examples. See
[reference selection](https://github.com/releaseway/actions/blob/main/docs/action-references.md)
for the steps.

This README describes its checkout; read the docs at the selected
tag or commit to check compatibility with a published release.

## Requirements

Configure the following prerequisites for runs that need to publish new versions:

- the package must already exist on the public npm registry;
- npm Trusted Publishing must be configured for the calling GitHub workflow;
- the publish job must run on a GitHub-hosted runner;
- the job must grant `contents: read` and `id-token: write`;
- every publishable package must declare repository metadata that resolves to the current GitHub repository;
- caller-owned install/build steps must finish before npm-actions runs.

The publication target is always `https://registry.npmjs.org/`. Other npm-compatible
registries are outside the scope of npm-actions.

npm-actions does not accept or fall back to a long-lived npm publish token. An optional
read-only `NODE_AUTH_TOKEN` may be supplied when registry metadata requires
authentication; it is isolated from the publication subprocess.

## Quick start

For an ordinary package, no Releaseway config file is required.

```yaml
name: Publish

on:
  push:
    tags:
      - "v*"

permissions:
  contents: read
  id-token: write

jobs:
  publish:
    runs-on: ubuntu-24.04

    steps:
      - uses: actions/checkout@<checkout-sha>

      # Run your install/build steps here when the package needs them.

      - id: npm
        uses: releaseway/npm-actions@<npm-actions-sha>

      - run: echo '${{ steps.npm.outputs.packages }}'
```

The action itself runs on GitHub's Node 24 JavaScript-action runtime, so the caller does
not need to install Node.js just for npm-actions.

A successful `packages` output is a JSON array:

```json
[
  { "name": "@scope/a", "version": "1.2.3", "state": "already-published" },
  { "name": "@scope/b", "version": "2.0.0", "state": "published" }
]
```

The stable states are:

- `already-published`: the exact version was public during initial lookup. Current source and historical artifact bytes have not been compared.
- `published`: a candidate's frozen final tarball is confirmed live with matching SHA-512. This also covers an identical concurrent publication.
- `staged`: npm accepted a stage submission. The version is not yet confirmed public.

Already-public results appear first, ordered by package name; candidate results follow
their planned execution order. Output is written only after successful completion.

When every version is public, the action completes without packing, provisioning a
toolchain, resolving native Releases, or requiring publish OIDC authority.

## What gets published

To publish bytes already verified in a separate job, use the optional
[`artifacts-manifest` contract](docs/prepacked-artifacts.md). It accepts source-bound
tarballs and SHA-512 SRI values, verifies all candidates before publication and
emits a separate `artifact-report-path`. Omit the input to retain automatic packing.

`package.json` remains authoritative for npm metadata, including `name`, `version`,
`bin`, `files`, `exports`, dependencies, and `publishConfig`.

npm-actions uses package-manager-native packing:

- npm project → `npm pack`;
- pnpm project → the exact pnpm version from the root `packageManager`;
- Yarn project → the exact Yarn version from the root `packageManager`.

pnpm and Yarn projects must declare an exact `packageManager` version. This preserves
package-manager-specific publication behavior such as `workspace:` dependency rewriting.

Packages with `private: true` are excluded.

## Monorepos

npm-actions consumes the repository's existing workspace definition instead of adding
another package glob system.

It supports:

- npm/Yarn workspace metadata from the root `package.json`;
- pnpm workspace metadata from `pnpm-workspace.yaml`.

The repository root is also considered a package. If it is not `private: true`, it must
contain valid publishable package metadata.

Publication selection is registry-based rather than Git-diff-based. For every discovered
publishable `name@version`, npm-actions asks the registry whether that immutable
version already exists.

Workspace publication planning uses candidates' final packed manifests and immutable
snapshots of published registry manifests. Local source for an already-public package is
never used to reconstruct its historical release.

The planner resolves npm aliases to their actual registry package names and SemVer
ranges. A satisfying live version takes precedence over a planned candidate. When no
live version satisfies a managed dependency, the selected candidate must satisfy its
range.

`dependencies` and `optionalDependencies` create ordering edges when they need a
candidate. Optional declarations override the same install name in `dependencies`.
Peers receive range validation without ordering edges; development dependencies are
excluded. Hard cycles without a live resolution fail before publication.

A direct candidate's required internal dependencies must already be live or be direct
candidates that become live first. A staged-only candidate cannot satisfy that
requirement.

Optional dependencies retain ordering but do not impose the required-dependency live
gate. Existing external package availability and application behavior remain outside
this managed-workspace check.

## Version selection and artifact verification

Version selection asks whether an exact `name@version` is already public. It is
independent of the current `latest` tag and needs no local tarball. Package metadata,
version identity, and registry read errors are validated before a version can become a
candidate. Public absence can still represent a version reserved by a pending stage.

Already-public registry versions are read-only. They are not repacked, republished,
compared with current source, or checked against the current native Release commit.

During lockstep tag-derived packing, the local manifest versions of all publishable
workspace packages are temporarily materialized, including already-public dependencies,
so workspace dependency resolution stays consistent after a partial failure. Original
manifests are restored byte-for-byte. If restoration fails, other manifests are still
restored and the error reports recovery copies outside the disposable run directory.

The caller owns version bumps: changing source without changing an already-public
version does not cause this action to detect or publish those changes. Updating the
action runtime affects only newly published native package versions.

For every candidate, npm-actions freezes the final tarball's SHA-512, packed manifest,
publication mode, tag and access options before the first mutation. It checks every
prepared file before publication begins and checks the relevant file again before
submitting it. Polling reuses the frozen digest rather than repacking or hashing the
file repeatedly.

If a candidate becomes public while this run prepares or submits it, npm-actions accepts
it only if the live `dist.integrity` contains the same valid SHA-512. Missing,
weaker-only, malformed, or different integrity fails. This exact-artifact check applies
to prepared candidates; it does not reinterpret initially public versions as historical
build-reproduction claims.

Dist-tags and package-level access for already-public versions are not repaired. For new
publications, `publishConfig.tag` and `publishConfig.access` are honored. A prerelease,
or a version below current `latest`, requires an explicit tag.

### Git-tag version provenance

Repositories that keep template versions in source can derive the publication version
from the immutable Git tag that resolves to the checked-out `GITHUB_SHA`:

```yaml
schema: 1

version:
  source: git-tag
  prefix: v
  prerelease-tag: next

publish:
  mode: direct
```

With this policy, npm-actions reads the remote `origin` tag graph, requires exactly one
matching SemVer tag on `GITHUB_SHA`, and uses the tag version for registry planning and
packing. Package manifests are materialized only while the package manager packs
candidates and are restored byte-for-byte afterward. This keeps the checked-out source
identity unchanged while making tag provenance the version authority.

When the resolved tag is a prerelease, optional `prerelease-tag` supplies the npm
dist-tag without mutating package metadata. A packed `publishConfig.tag` may agree with
that value but cannot conflict with it.

Declare both channels in the repository publication policy to restart a version series
without editing `package.json`:

```yaml
schema: 1

version:
  source: git-tag
  prefix: v

publish:
  mode: direct
  channels:
    stable: latest
    prerelease: next
```

An explicitly declared stable channel allows `1.2.0` to publish to `latest` even when
its previous value is `11.0.4`. Prereleases use `next`; a prerelease channel cannot be
`latest`. Omitted channels retain the existing prerelease and version-decrease checks.
Per-package `publish.channels` overrides individual repository channels. A conflicting
packed `publishConfig.tag` or legacy `version.prerelease-tag` fails before any
publication.

Tag-derived versions are materialized only for packing and original manifests are
restored; callers do not need a version or channel rewrite step. Existing published
versions retain registry-first skip behavior and are not retagged by a retry.

The policy applies one lockstep version to every publishable workspace package.
Repositories with independently versioned packages should keep `package.json` versions
authoritative instead.

### Select one release tag

With `version.source: git-tag`, pass `release-tag` when multiple SemVer tags point
at the publication commit (for example `v1.2.0-rc.0` and `v1.2.0`). The action checks
the exact remote tag, configured prefix and final commit before using its version.
An existing `release-commit` override still requires its normal marker validation.
Omitting `release-tag` preserves automatic selection and rejects ambiguous tags.

The optional policy file may omit `schema`; omission always means schema 1, even
if future formats are introduced. Explicit numeric `schema: 1` remains supported.
Null, strings, booleans and unsupported schema numbers are errors.

## Direct and staged publishing

Staged publishing is the repository default:

```yaml
schema: 1

publish:
  mode: stage
```

Direct publishing is an explicit repository or package-level opt-in:

```yaml
schema: 1

publish:
  mode: stage

packages:
  "@scope/conventional":
    publish:
      mode: direct
```

A Trusted Publisher connection always allows `npm stage publish`. A repository that
opts into `direct` must also enable `Allow npm publish` for that Trusted Publisher in
npm.

The config path is fixed:

```text
.github/npm/packages.yml
```

There is no per-run publish-mode input.

For preparation and npm publication in one workflow, pass
`with: { release-commit: "${{ steps.release.outputs.commit }}" }` from
`releaseway/actions/prepare` and configure `version.source: git-tag`. The checkout must
remain at `GITHUB_SHA`.

Releaseway verifies that the selected marker's sole parent is this workflow source and
that both trees are identical, then resolves the version from a remote tag at the marker
SHA. A different tree, unrelated commit, malformed marker, or ambiguous tag fails.
Native companion releases must bind to the same marker SHA. Without this input, the
existing exact-checkout-SHA policy is unchanged.

`direct` submits the verified tarball through `npm publish`, then waits for npm's
publish-time malware scan to expose the exact version in the live registry. A successful
subprocess is not enough: npm-actions reports `published` only after the live
`dist.integrity` exactly matches the final local tarball. The default wait is 20 minutes
with 10-second polling.

A direct `Cannot publish over previously staged version` conflict triggers read-only
live-integrity observation. The conflict itself is not considered acceptance; a matching
live artifact is still required. No publication write is blindly retried.

`stage` submits the verified tarball through `npm stage publish`. Inspection, approval,
and rejection of a pending staged version remain maintainer operations in npm's
staged-publishing flow and require the applicable npm 2FA approval. npm-actions does not
inspect, approve, reject, replace, or silently convert a conflicting pending stage.

## Progress and optional parallel publication

The action logs each package's preparation, packing or prepacked import, npm
command, and public verification with start/end states and elapsed seconds. npm
commands and public verification emit a waiting heartbeat every 30 seconds. The
message identifies the observed operation; it does not identify a malware-scan
cause. Packing remains synchronous and logs its start and end. Elapsed times use
the runner's monotonic clock. Default logs and workflow error annotations omit
raw subprocess output, arbitrary error stacks, environment values and credentials.

Publication is serial by default. To overlap independent package publications:

```yaml
- id: npm
  uses: releaseway/npm-actions@<npm-actions-sha>
  with:
    publish-concurrency: "2"
```

`publish-concurrency` is a positive safe integer, default `1`. It limits active
package workflows, including the npm command and the subsequent public wait.
Preparation and packing of the complete candidate set finish before any publish.
The frozen dependency selections, modes, channels and expected digests do not
change while scheduling. Ready candidates use publication-plan order; a waiting
dependency does not prevent a later independent candidate from running.

A direct candidate completes only after its frozen SHA-512 is verified public.
Staged candidates complete at stage acceptance. Required direct dependencies
still cannot rely on staged-only candidates; optional ordering and range-only
peer checks retain their existing meanings. Before each direct mutation the
selected required versions are rechecked. Parallelism does not make a workspace
release atomic or guarantee a particular speedup.

After the first unresolved package failure, no new publication starts. In-flight
requests are allowed to finish and are verified within their existing budgets
before owned files are removed. A local error or termination is not remote
cancellation. Uncertain writes are not automatically repeated. Other in-flight
packages can complete after the primary failure; their confirmed results remain
in the reports. Results retain initially-public name order followed by candidate
plan order, independently of completion order.

The 20-minute budget applies separately to each public verification, after the
npm command completes (or after a recognized pending conflict). It is not a
subprocess timeout. A hung npm command can still hold a slot and delay draining;
forced runner termination may prevent final reports from being saved.

`execution-report-path` points to a separate
[execution report v1](contracts/npm-execution-report-v1.schema.json). It records
overall and per-package timings, local completion/failure, unstarted packages,
and publication observations. `unknown` does not mean a write was rejected.
Summed package durations overlap during parallel runs and are not wall time or
measurements of npm's internal scanning. Existing `packages`, `report-path`,
`diagnostics-path` and prepacked-only `artifact-report-path` keep their schemas.
Preserve this file with an `if: always()` artifact-upload step when needed beyond
the runner job. Read-only initial `already-published` classification retains its
existence-only meaning; supplied prepacked digests retain their stricter checks.

`npm-command` measures the publisher request wrapper, including private-context
setup and cleanup. It does not isolate subprocess CPU time or service-side time.

## Package bootstrap

Brand-new npm packages are outside npm-actions.

A maintainer must first create the package on npm and configure its Trusted Publisher
for the GitHub workflow. After that bootstrap, npm-actions manages subsequent automated
direct or staged releases.

If a discovered publishable package does not exist in npm, the action fails before any
package is published.

## Native CLI distribution

A package may publish a small npm launcher while keeping platform-native executables in
the same repository's public immutable GitHub Release.

Native distribution is explicit configuration:

```yaml
schema: 1

publish:
  mode: stage

packages:
  "@scope/tool":
    distribution:
      type: github-release
      tag: "v{version}"
      cache-env: TOOL_CACHE_DIR

      targets:
        darwin-arm64:
          asset: tool_{version}_darwin_arm64.tar.gz
          executable: tool

        linux-x64-gnu:
          asset: tool_{version}_linux_x64.tar.gz
          executable: tool

        linux-x64-musl:
          asset: tool_{version}_linux_x64.tar.gz
          executable: tool

        win32-x64:
          asset: tool_{version}_windows_x64.zip
          executable: tool.exe
```

A native package declares one launcher path in npm `bin`. Multiple command names may
point to that same path:

```json
{
  "bin": {
    "tool": "bin/launcher.js",
    "t": "bin/launcher.js"
  }
}
```

All names share one generated launcher, runtime and native executable cache. Existing
string and single-command `bin` declarations remain supported. Multiple launcher paths
are rejected.

For multiple commands, names start with a letter or number and contain only letters,
numbers, `.`, `_`, `+`, and `-`; trailing dots, Windows device names and
case-insensitive command/shim collisions (such as `tool` with `TOOL` or `tool.cmd`) are
rejected. This adds command entry points without extra shell arguments or
invocation-name-based multicall behavior.

The package-manager-produced tarball must leave that packed bin target available for a
generated thin Releaseway wrapper and must not occupy the Releaseway-owned
`.releaseway/native.json` or `.releaseway/runtime.cjs` paths.

The bin path must be extensionless or end in `.js`, `.mjs`, or `.cjs`. `.mjs` uses an
ESM wrapper, `.cjs` uses CommonJS, and `.js` or extensionless paths follow the packed
package's `type` field. Both wrapper forms resolve their installed real path, load the
same bundled CommonJS runtime, and pass that runtime the exact generated manifest path
rather than searching parent directories.

Supported runtime targets are:

```text
darwin-arm64
darwin-x64
linux-arm64-gnu
linux-x64-gnu
linux-arm64-musl
linux-x64-musl
win32-arm64
win32-x64
```

Supported assets are `.tar.gz` and `.zip`. Asset names may contain the same `{version}`
template as release tags. Multiple runtime targets may intentionally reuse one asset,
for example when one static Linux archive is valid on both glibc and musl. Each target
still declares its exact archive-relative executable path.

For each new native publication candidate, npm-actions verifies that:

- the GitHub repository is public;
- the referenced same-repository Release exists and is published;
- the Release is immutable;
- the configured tag resolves to the exact checked-out `GITHUB_SHA`;
- every configured asset exists exactly once and is uploaded;
- every configured asset exposes a valid GitHub SHA-256 digest.

The digest is embedded into the generated npm runtime metadata. Users do not copy
digests into `packages.yml`.

Private GitHub Release-backed native assets are not supported.

## Native runtime behavior

The GitHub Action itself runs on Node 24. The generated installed native runtime is
bundled for Node 22 and newer so a package may expose an `engines.node >=22` consumer
contract independently of the Action runtime.

Installing the npm package does not download a native binary. npm-actions does not add a
`postinstall` downloader, so installation remains compatible with
`npm install --ignore-scripts`.

On first CLI execution, the generated wrapper loads `.releaseway/runtime.cjs`, which:

1. detects the current OS, CPU architecture, and Linux libc variant;
2. selects exactly one configured target;
3. checks a user-scoped SHA-256-keyed cache;
4. downloads the public GitHub Release asset on cache miss;
5. verifies the complete archive SHA-256 before extraction;
6. extracts only the configured regular executable;
7. atomically promotes the verified executable into the cache;
8. executes it with the original arguments and inherited stdio.

The launcher rejects traversal paths, absolute paths, symbolic links, hard links, device
entries, unsupported archive types, digest mismatches, and undeclared runtime targets.

Native preparation has adjustable time and size budgets. Asset downloads stream into
a temporary file and verify SHA-256 before cache promotion. Cache validation hashes
files without loading the whole archive into memory. Defaults are:

| Environment variable | Default |
| --- | --- |
| `RELEASEWAY_NATIVE_API_TIMEOUT_MS` | 30,000 (30 seconds) |
| `RELEASEWAY_NATIVE_DOWNLOAD_TIMEOUT_MS` | 240,000 (4 minutes) |
| `RELEASEWAY_NATIVE_EXTRACT_TIMEOUT_MS` | 120,000 (2 minutes) |
| `RELEASEWAY_NATIVE_MAX_ARCHIVE_BYTES` | 1,073,741,824 (1 GiB) |
| `RELEASEWAY_NATIVE_MAX_EXECUTABLE_BYTES` | 1,073,741,824 (1 GiB) |
| `RELEASEWAY_NATIVE_MAX_EXPANDED_BYTES` | 4,294,967,296 (4 GiB) |

Set a positive integer to override a budget for larger assets or slower networks.
The download and extraction budgets also protect pinned toolchain provisioning in
the Action. These budgets apply to preparation; the launched CLI keeps its normal
execution lifetime and argument/exit-status behavior. Failed preparation removes
temporary cache entries and releases their locks so a later invocation can recover.

Cache locations follow the platform and use a versioned content-addressed layout. Set
`RELEASEWAY_NATIVE_CACHE_DIR` to override the cache root globally. A package may also
declare `distribution.cache-env`; when that environment variable is non-empty, it takes
precedence over the generic override. This lets an existing CLI preserve a
product-specific cache-root contract while using the Releaseway runtime.


```text
Linux   $XDG_CACHE_HOME/releaseway/npm-actions/native/v2/sha256/<archive-digest>/
        or ~/.cache/releaseway/npm-actions/native/v2/sha256/<archive-digest>/

macOS   ~/Library/Caches/releaseway/npm-actions/native/v2/sha256/<archive-digest>/

Windows %LOCALAPPDATA%\releaseway\npm-actions\native\v2\sha256\<archive-digest>\
```

Each archive digest directory stores one verified `archive.bin` plus independent
executable entries under `executables/<sha256(normalized executable path)>/`. Packages
that select different executable paths from the same archive therefore share one archive
download without overwriting each other's executable cache.

Corrupt executable content rebuilds only that executable entry; corrupt archive content
refreshes only the archive files and leaves other verified executable entries intact.

## Read-only npm authentication

Most public npm metadata reads need no token.

When a workflow needs authenticated read access, provide a read-only token only on the npm-actions step:

```yaml
- id: npm
  uses: releaseway/npm-actions@<npm-actions-sha>
  env:
    NODE_AUTH_TOKEN: ${{ secrets.NPM_READ_TOKEN }}
```

npm-actions removes token-bearing environment and npm authentication configuration
before invoking the publish CLI. Publication still succeeds only through the GitHub
Actions OIDC exchange with npm Trusted Publishing.

## Retry behavior

### Release diagnostics

The `packages` output remains available after a successful release. The `report-path`
output points to a runner-local JSON report on success or failure. The job summary shows
a package table with the overall status, stage, failing package and per-package result;
the full JSON report stays at `report-path`. The report records the source commit,
prepared package versions, publish modes, candidate SHA-512 integrities, completed results
and failure stage.

Failures before plan preparation have no completed plan. A partial publication preserves completed
package results and identifies the failing package. Raw errors, subprocess output,
environment values and authentication credentials are excluded from the report.

The report is stored separately from cleaned-up publication artifacts and lasts for
the runner job. To retain it after that job, upload it with an `always()` step:

```yaml
- id: npm
  uses: releaseway/npm-actions@<npm-actions-sha>

- uses: actions/upload-artifact@<upload-artifact-sha>
  if: always() && steps.npm.outputs.report-path != ''
  with:
    name: npm-release-report
    path: ${{ steps.npm.outputs.report-path }}
```

The report describes what happened; it does not authorize retrying a publication or
approving a staged version.

### Separate operation diagnostics

`diagnostics-path` returns a separate schema 1 JSON file alongside the unchanged
legacy `report-path`. Per-package verification distinguishes `exists` for an
already-public version, `sha512` for verified published bytes, and `stage-accepted`
for an accepted stage submission. Stage acceptance is not public availability.
Channel verification remains `not-checked`; this action does not repair dist-tags.

Partial results and stable error/recovery metadata survive controlled failures
when filesystem/output access work. Raw errors, tokens and subprocess output are
excluded. Upload the file explicitly when passing it between jobs.

### Rerunning a workflow

The complete workspace is classified before toolchain provisioning or packing. All
candidate preflight work finishes before the first npm mutation: final artifact
construction, native provenance, dependency availability, publication options, and OIDC
checks.

The action uses one frozen release plan per execution. Before direct publication it
rechecks the selected required internal versions are still live. A concurrent
publication or ambiguous subprocess failure can be resolved by a matching live digest;
it never justifies replacing a version or blindly resubmitting a write.

A network or registry failure can still interrupt a multi-package release. The error
identifies completed candidates. A whole-workflow rerun creates a new plan: versions
that are now public become `already-published`, while remaining candidates are prepared
with the caller's current source and toolchain. This is version-level rerun behavior,
not verification of a previous run's local bytes.

A pending staged-version conflict that cannot be resolved through a matching live
artifact fails. Pending-stage inspection, approval and rejection remain maintainer
operations. Registry reads have a 30-second request timeout; direct live verification
uses a 20-minute overall deadline with 10-second polling.

## Scope

npm-actions owns npm publication automation after package bootstrap.

It does not choose versions, bump versions, generate changelogs, decide release
triggers, perform product builds, create GitHub Release assets, approve npm staged
releases, or publish to non-npmjs registries.

For the source-tag and release-tag flow, see the
[same-run release guide](https://github.com/releaseway/actions/blob/main/docs/app-free-release.md).
It keeps npm in the registered product workflow and connects the selected
automation refs through full SHA pins.

<a id="repository-validation"></a>

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for the repository toolchain, local checks,
dependency maintenance, candidate acceptance and source-state profiling. Those
maintainer tools are separate from the npm, pnpm or Yarn setup in your product.
