# pi-river 0.3.2 catalog update design

## Intent

Refresh pi-river's documentation-verified River inference catalog and routine compatibility notes, then publish v0.3.2. This keeps new River models selectable with accurate Pi metadata instead of conservative fallback values.

## Goals

- Add `zai-org/GLM-5.4` with River-verified context, output, pricing, and reasoning controls.
- Verify image input from Z.ai's GLM-5.4 guide without copying Z.ai's different context limit into River's configuration.
- Add regression coverage for fresh discovery, cached/offline upgrades, exact reasoning choices, and native request behavior.
- Update the README catalog/source notes, CHANGELOG, and package versions for 0.3.2.
- Run the offline suite, packaging checks, and a packaged Pi smoke test before pushing the release tag.

## Non-goals and anti-goals

- Do not use River credentials, live account/Console requests, or billed inference smoke tests.
- Do not add `Qwen/Qwen4-35B-A3B-FP8`: River's Models and access guide explicitly says its base model is not offered on public inference endpoints, despite its inference-price row.
- Do not infer capabilities from model-family names or add training/sampling-only models.
- Do not change Console behavior when the published endpoint and schema contracts still match the extension.
- Do not add dependencies or replace Pi's native streaming/tool handling.

## Constraints and verified sources

- River Models and pricing: `zai-org/GLM-5.4`, 262,144-token combined context, 128K maximum output, $1.12/M input, $0.208/M cached input, $3.52/M output, and no cache-write fee. Preserve the existing River convention that displayed `128K` means 128,000.
  https://docs.river.ai/guides/inference-models/
- River API controls: reasoning is required; expose Pi `low`, `high`, and `max`, reject `off`, and keep unsupported intermediate choices unavailable. River maps `minimal`, `medium`, and `xhigh` to its three tiers, but Pi's exact public choices remain the existing explicit GLM mapping.
  https://docs.river.ai/guides/inference-controls/
- Z.ai GLM-5.4 guide: image input is supported. River's lower 262,144-token limit remains authoritative for this provider.
  https://docs.z.ai/guides/llm/glm-5.4
- River quickstart, images, tools, limits, and Console `llms.txt`: recheck existing request and report contracts; no authenticated verification is in scope.
  https://docs.river.ai/guides/inference/
  https://docs.river.ai/guides/inference-images/
  https://docs.river.ai/guides/inference-tools/
  https://docs.river.ai/guides/inference-limits/
  https://console.river.ai/llms.txt

## Approaches

1. **Public documentation sync (selected):** add only models whose public inference support and exact metadata are documented. This satisfies the user's docs-only direction and avoids credential use. Undocumented live-only IDs continue through existing generic discovery with explicit unverified labels.
2. **Authenticated live-catalog sync:** reconcile `/v1/models` using `RIVER_API_KEY`. This could identify account-specific additions but was not selected and would require explicit credential authorization.
3. **Generic discovery only:** make no built-in metadata change. This would expose GLM-5.4 when returned live but with fallback limits and estimated pricing, so it does not meet the catalog-update goal.

## Implementation outline

- Extend the exact-ID constants, `METADATA`, `PRICING`, and GLM reasoning branch in `extensions/river.ts`.
- Add failing tests first, then the minimal catalog changes; include cached fallback upgrades and native image/tool/JSON-schema/reasoning replay coverage for GLM-5.4.
- Update the README model table and verified-version note only where supported by the actual test environment.
- Add the 0.3.2 CHANGELOG entry and bump `package.json` plus the root `package-lock.json` version.
- Verify with `npm test`, `git diff --check`, `npm pack --dry-run`, and an offline packaged-Pi model-listing smoke test.
- Commit on `main`, create and push `v0.3.2`, then verify CI/release workflows, the GitHub Release, and npm publication. No success claim will rely on an unrun check.
