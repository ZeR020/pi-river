# River Catalog 0.3.2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add documentation-verified GLM-5.4 support, refresh routine River compatibility documentation, and publish pi-river v0.3.2.

**Architecture:** Keep the existing single-file provider and native Pi streaming path. Extend the exact-ID metadata/pricing/reasoning tables so live discovery, docs-verified union fallback, and persisted snapshots all construct the same GLM-5.4 configuration. Use public documentation only; no credentialed River requests or billed inference.

**Tech Stack:** TypeScript, Node 22/24 test runner, Pi 1.5.0 SDK, Bubblewrap offline tests, npm/GitHub Actions release workflow.

**Spec:** `docs/superpowers/specs/2026-12-27-river-catalog-0.3.2-design.md`

## Global Constraints

- Exact new ID: `zai-org/GLM-5.4`; River context `262144`, maximum output `128000`, input `$1.12`/M, cached input `$0.208`/M, output `$3.52`/M, cache-write `$0`.
- Pi thinking levels are exactly `low`, `high`, `max`; payloads use the same strings. Reasoning cannot be turned off.
- Image support is verified by https://docs.z.ai/guides/llm/glm-5.4; River's limits/prices/controls remain authoritative over the author's different deployment limits.
- Do not add `Qwen/Qwen4-35B-A3B-FP8` or other training/sampling-only models. Do not infer metadata from model-family substrings.
- Use fake credentials and mocked HTTP only. No live River account, Console, catalog, or billed inference requests.
- No new dependencies, custom streaming adapter, or unrelated Console changes.

## Review Focus

- **Live omission:** GLM-5.4 must remain selectable when `/v1/models` omits it; pinned by Task 1's union/catalog assertions.
- **Old snapshot:** a cached unverified GLM-5.4 must upgrade to exact metadata, pricing, image input, and reasoning; pinned by Task 1's offline-restoration assertions.
- **River/author conflicts:** River's `262144` context and displayed `128K` → `128000` must win over Z.ai's 1M deployment; pinned by Task 1's exact numeric assertions.
- **Reasoning selector/wire mismatch:** only Low/High/Max are selectable and each emits the matching `reasoning_effort`; pinned by Task 1's Pi-level and payload assertions.
- **Exact-ID boundary:** similarly named unknown models retain unverified behavior; pinned by Task 1's `riverThinking` negative case.

---

### Task 1: GLM-5.4 catalog and native request support

**Files:**
- Modify: `extensions/river.test.ts`
- Modify: `extensions/river.ts`

**Interfaces:**
- Consumes: existing `riverThinking(id)`, `modelConfig(id)`, `unionIds(liveIds)`, `ModelRuntime`, and native `streamSimple` behavior.
- Produces: verified configuration for `zai-org/GLM-5.4` through every existing discovery/restoration path; no exported signature changes.

- [ ] **Step 1: Add failing GLM-5.4 regression coverage**

Add test constant `GLM4 = "zai-org/GLM-5.4"` and extend the existing tests rather than creating a parallel harness:

- `effort mappings apply only to documented exact IDs`: require `riverThinking(GLM4).map?.max === "max"`; require a similarly named unknown ID to have `effort === false`.
- `live membership uses documented prices and per-model output budgets`: include GLM4 in the mock catalog and expected model count; assert context `262144`, max output `128000`, cost `{ input: 1.12, output: 3.52, cacheRead: 0.208, cacheWrite: 0 }`, input `["text", "image"]`, unverified labeling absent, and calculated million-token cost.
- `actual Pi reasoning choices and requests match documented controls`: include GLM4 with levels and payloads `["low", "high", "max"]`.
- `offline restoration upgrades new models to their documented capabilities and limits`: seed GLM4 with text-only, non-reasoning, `16384`/`4096`, estimated-price fallback data; assert all verified fields after restoration.
- Empty-catalog, cold-factory, docs-omission, and cold-Pi assertions: include GLM4 in expected docs-verified IDs/counts and CLI output.
- Add GLM4 to the existing native request loop so images, tools, JSON schema, reasoning replay, usage, and cost are exercised through Pi's real OpenAI-completions adapter.

- [ ] **Step 2: Run the tests and confirm the new coverage fails**

Run: `npm test`

Expected: FAIL because GLM4 has no verified metadata/pricing/reasoning and expected catalog counts/IDs do not yet include it. Existing tests must remain otherwise valid; do not weaken assertions to make the red state pass.

- [ ] **Step 3: Implement the minimal exact-ID catalog update**

In `extensions/river.ts`:

- Add `const GLM_LATEST = "zai-org/GLM-5.4"` (or an equivalently clear unique constant).
- Add `METADATA[GLM_LATEST] = { contextWindow: 262_144, maxTokens: 128_000 }`; the existing metadata default intentionally exposes text and image input.
- Add `PRICING[GLM_LATEST] = { input: 1.12, output: 3.52, cacheRead: 0.208, cacheWrite: 0 }`.
- Include GLM_LATEST in the existing exact GLM branch of `riverThinking`, preserving the current Pi map and `supportsReasoningEffort` behavior.
- Add a source comment for Z.ai's image verification if needed; do not copy its 1M context or enable Z.ai-only `tool_stream` behavior.

- [ ] **Step 4: Run focused and complete verification**

Run: `npm test`

Expected: strict TypeScript passes and all tests, including GLM4 fresh/offline/native/CLI cases, pass with fake credentials and no network.

Run: `git diff --check`

Expected: no output and exit 0.

- [ ] **Step 5: Commit the tested catalog change**

Commit only `extensions/river.ts` and `extensions/river.test.ts` with message `feat: add GLM-5.4 to the River catalog`. Include the River models/controls and Z.ai GLM-5.4 source URLs in the commit body.

### Task 2: Documentation, version, and package verification

**Files:**
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: Task 1's verified GLM4 behavior and actual Pi 1.5.0/Node test environment.
- Produces: a consistent v0.3.2 release commit suitable for the existing tag-triggered workflow.

- [ ] **Step 1: Update user-facing catalog and compatibility documentation**

In `README.md`:

- Change the tested Pi claim from 1.4.0 to 1.5.0, matching the installed dev SDK used by the passing suite.
- Add GLM-5.4: context `262,144`, output `128,000`, thinking `Low / High / Max`.
- Include GLM-5.4 in the no-Off and default-Max explanations; retain the existing image note and 128K convention.
- Add Z.ai's GLM-5.4 guide as the image-input source without implying River inherits Z.ai's limits.

In `CHANGELOG.md`, add `[0.3.2] - 2026-12-27` with GLM4's exact ID, limits, image support, thinking levels, and rates. Note that public inference/Console contracts and existing model metadata were rechecked and required no other compatibility changes; do not claim authenticated or billed verification.

- [ ] **Step 2: Bump release versions**

Set the version to `0.3.2` in `package.json` and in both the root and `packages[""]` entries of `package-lock.json`. Do not rewrite resolved dependency versions or the lockfile structure.

- [ ] **Step 3: Run routine release checks**

Run and record actual results for:

```bash
npm test
git diff --check
npm pack --dry-run
node --version
./node_modules/.bin/pi --version
```

Expected: all tests pass; diff check is clean; the package dry run includes the four extension runtime files and CHANGELOG and excludes tests/planning notes; versions are reported accurately.

Perform a packaged-Pi smoke check entirely inside one Bash call: run `npm pack` into a temporary directory, unpack the tarball, then load the unpacked `extensions/river.ts` through Pi's CLI with a mocked `/v1/models` boundary and fake key as in the cold-Pi tests. Assert `--list-models river` exits 0 and prints `zai-org/GLM-5.4`, with no credential or network error. Do not use a real key or a live prompt.

- [ ] **Step 4: Review and commit the release files**

Inspect `git diff -- README.md CHANGELOG.md package.json package-lock.json` and ensure every claim matches executed evidence. Commit only those four files with message `chore: release pi-river 0.3.2`.

### Task 3: Independent review and publication

**Files:**
- Review: all commits since `d354f0e`
- Create: local tag `v0.3.2` on the final release commit

**Interfaces:**
- Consumes: Tasks 1–2 commits and their verification evidence.
- Produces: pushed `main`, pushed `v0.3.2`, successful CI/release workflows, GitHub Release, and npm `pi-river@0.3.2`.

- [ ] **Step 1: Obtain a fresh whole-change review**

Ask a fresh Reviewer agent to inspect `git diff d354f0e..HEAD` against the spec, public-source values, test adequacy, package contents, and release safety. Classify findings by severity; resolve any real blocker with a regression test and rerun affected checks before publication. Do not treat the review summary as evidence without inspecting the actual diff.

- [ ] **Step 2: Run final pre-push verification**

Run `npm test`, `git diff --check`, `npm pack --dry-run`, and `git status --short --branch`. Fetch `origin` with tags as its own host-Git Bash call, then confirm the local release commits are ahead of (not diverged from) `origin/main`, the working tree is clean, and `v0.3.2` does not already exist locally or remotely.

- [ ] **Step 3: Tag and push through separate host-Git calls**

Create `v0.3.2` on the final release commit using the repository's existing lightweight-tag convention. Push `main` in one Bash call, then push `refs/tags/v0.3.2` in a separate Bash call. Never force-push or chain network Git with commits/other network Git operations.

- [ ] **Step 4: Verify published artifacts**

Use `gh run list`/`gh run view` to wait for and inspect both CI on `main` and the tag `release` workflow. Expected: all jobs succeed; tag/version check, offline tests, npm provenance publish, and generated GitHub Release complete.

Verify with `gh release view v0.3.2` and `npm view pi-river@0.3.2 version dist-tags.latest`. Report the release URL, npm version, test count, and any checks not performed. If either workflow fails, stop publication claims and diagnose the actual failed step before making another change.
