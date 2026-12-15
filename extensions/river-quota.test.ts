import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, RegisteredCommand } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import registerRiver from "./river.ts";
import { loadQuota } from "./river-console.ts";

// Also suppress provider discovery when this test file runs outside test.sh.
process.env.PI_OFFLINE = "1";

// Shapes from riverai-org/river-cli tests/api_key_contract.rs and billing_usage_audit_contract.rs.
const key = "rv_mock-private-1234";
const wallet = {
	team_id: "team-1", status: "active", balance_usd: 10, credit_limit_usd: 2, held_usd: 3,
	available_usd: 9, balance_updated_at: "2026-11-01T12:00:00Z",
};
const summary = {
	total_prompt_tokens: 100, total_cached_tokens: 75, total_completion_tokens: 20,
	total_training_tokens: 0, total_tokens: 120, total_requests: 3, total_cost_usd: 1.5,
};
const row = {
	model_name: "deepseek-ai/DeepSeek-V4.1-Flash-1214", event_type: "inference", prompt_tokens: 100,
	cached_tokens: 75, completion_tokens: 20, training_tokens: 0, total_tokens: 120, request_count: 3, cost_usd: 1.5,
};
const reports: Record<string, unknown> = {
	"/billing/balance": wallet,
	"/usage/summary?days=30": summary,
	"/usage/by-model?days=1": [],
	"/usage/by-model?days=7": [{ ...row, cost_usd: 0 }],
	"/usage/by-model?days=30": [row, { ...row, event_type: "training", prompt_tokens: 0, cached_tokens: 0,
		completion_tokens: 0, training_tokens: 2000, total_tokens: 2000, cost_usd: 0.5 }],
};
const origin = "https://console.river.ai/api";

test("Console requests billed account reports with the River key; caches are a subset of prompts", async (t) => {
	const calls: [string, RequestInit][] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Response.json(reports[url.slice(origin.length)]);
	});
	const snap = await loadQuota(key, new AbortController().signal);
	assert.deepEqual(calls.map(([url]) => url).sort(), Object.keys(reports).map(path => origin + path).sort());
	for (const [, init] of calls) {
		assert.equal(init.method ?? "GET", "GET");
		assert.equal(init.redirect, "error");
		assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${key}`);
		assert.equal(new Headers(init.headers).get("user-agent"), "pi");
		assert.ok(init.signal);
	}
	assert.equal(snap.wallet.data?.scope, "Team");
	assert.equal(snap.wallet.data?.available, 9);
	assert.equal(snap.summary.data?.uncached, 25);
	assert.equal(snap.summary.data?.hit, 75);
	assert.equal(snap.summary.data?.total, 120);
	assert.equal(snap.models[30].data?.rows[0].share, 75);
	assert.equal(snap.models[30].data?.rows[1].hit, undefined);
	assert.equal(snap.models[30].data?.total, 2120);
	assert.equal(snap.models[7].data?.shareBy, "tokens");
	assert.equal(snap.models[7].data?.rows[0].share, 100);
	assert.deepEqual(snap.models[1].data?.rows, []);
	assert.ok(!JSON.stringify(snap).includes(key));
});

test("errors stay local to each report and never expose key, body or network errors", async (t) => {
	t.mock.method(globalThis, "fetch", async (url: string) => {
		if (url.includes("balance")) return new Response(key, { status: 403 });
		if (url.includes("summary")) return Response.json(summary);
		if (url.endsWith("=1")) throw Error(key);
		if (url.endsWith("=7")) return Response.json([{ ...row, cached_tokens: 101 }]);
		return new Response(`invalid ${key}`);
	});
	const snap = await loadQuota(key, new AbortController().signal);
	assert.match(snap.wallet.error ?? "", /403/);
	assert.equal(snap.summary.data?.cost, 1.5);
	for (const report of Object.values(snap.models)) assert.ok(report.error);
	assert.ok(!JSON.stringify(snap).includes(key));
});

async function command() {
	const commands = new Map<string, RegisteredCommand["handler"]>();
	await registerRiver({
		registerProvider() {},
		registerCommand(name, options) { commands.set(name, options.handler); },
	} satisfies Partial<ExtensionAPI> as unknown as ExtensionAPI);
	assert.deepEqual([...commands.keys()], ["river-quota"]);
	return commands.get("river-quota")!;
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function openPanel(t: TestContext) {
	const handler = await command();
	let panel!: Component & { dispose?(): void };
	let closed = false;
	const paint = (_color: string, text: string) => text;
	const ctx = {
		hasUI: true,
		modelRegistry: { getApiKeyForProvider: async (id: string) => id === "river" ? key : undefined },
		ui: { custom(factory: Function) {
			panel = factory({ terminal: { rows: 24 }, requestRender() {} }, { fg: paint, bg: paint, bold: String }, {}, () => { closed = true; });
		} },
	} as unknown as ExtensionCommandContext;
	await handler("", ctx);
	t.after(() => panel.dispose?.());
	return { render: (width = 90) => panel.render(width).join("\n"), press: (input: string) => panel.handleInput!(input), closed: () => closed };
}

test("only /river-quota registers; missing auth directs users to login without any Console calls", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("Unexpected network request"); });
	const handler = await command();
	let message = "";
	await handler("", { hasUI: true, modelRegistry: { getApiKeyForProvider: async () => undefined },
		ui: { notify(text: string) { message = text; } } } as unknown as ExtensionCommandContext);
	assert.match(message, /\/login river/);
	assert.equal(fetch.mock.callCount(), 0);
});

test("quota follows Fireworks tabs, period navigation, masked account and compact display", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async (url: string) => Response.json(reports[url.slice(origin.length)]));
	const ui = await openPanel(t);
	await tick();
	assert.match(ui.render(), /Balance +Tokens +Models +Account/);
	assert.match(ui.render(), /Available +\$9\.00/);
	assert.match(ui.render(), /Spent +\$1\.50/);
	ui.press("\x1b[Z");
	assert.match(ui.render(), /Team/);
	assert.match(ui.render(), /1234/);
	assert.doesNotMatch(ui.render(), /private/);
	ui.press("\t"); ui.press("\t");
	assert.match(ui.render(), /Cache hit +75%/);
	assert.match(ui.render(), /Uncached +25/);
	ui.press("\t");
	assert.match(ui.render(), /-1214/);
	assert.match(ui.render(), /█.*75%/);
	assert.match(ui.render(), /cache 75%/);
	assert.match(ui.render(), /training/);
	for (const width of [24, 48, 80]) assert.ok(ui.render(width).split("\n").every(line => visibleWidth(line) <= width));
	ui.press("\x1b[C");
	assert.match(ui.render(), /No usage/);
	ui.press("\x1b[C");
	assert.match(ui.render(), /token share/i);
	ui.press("\x1b[D");
	assert.match(ui.render(), /No usage/);
	assert.equal(fetch.mock.callCount(), 5);
	ui.press("q");
	assert.ok(ui.closed());
});

test("refresh and Escape cancel pending reports and ignore late results", async (t) => {
	const signals: AbortSignal[] = [];
	let resolve!: () => void;
	const pending = new Promise<void>(done => { resolve = done; });
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		signals.push(init.signal!);
		if (signals.length <= 5) await pending;
		else if (url.includes("balance")) return new Response(key, { status: 401 });
		return Response.json(reports[url.slice(origin.length)]);
	});
	const ui = await openPanel(t);
	assert.match(ui.render(), /Fetching River/);
	ui.press("r");
	await tick();
	assert.ok(signals[0].aborted);
	resolve();
	await tick();
	assert.match(ui.render(), /HTTP 401/);
	assert.doesNotMatch(ui.render(), /private/);
	assert.match(ui.render(), /Spent +\$1\.50/);
	ui.press("\x1b");
	assert.ok(ui.closed());
	assert.ok(signals[5].aborted);
});

test("long model reports keep the highest spend visible and allow scrolling without new requests", async (t) => {
	const rows = Array.from({ length: 12 }, (_, i) => ({ ...row, model_name: `model-${i}`, cost_usd: 12 - i }));
	const fetch = t.mock.method(globalThis, "fetch", async (url: string) => Response.json(
		url.includes("by-model") ? rows : url.includes("balance") ? { ...wallet, team_id: null, status: "frozen" } : summary));
	const ui = await openPanel(t);
	await tick();
	assert.match(ui.render(), /frozen/);
	ui.press("\x1b[Z");
	assert.match(ui.render(), /Personal/);
	ui.press("\x1b[Z");
	assert.ok(ui.render().split("\n").length <= 24);
	assert.match(ui.render(), /model-0 /);
	for (let i = 0; i < rows.length; i++) ui.press("\x1b[B");
	assert.match(ui.render(), /model-11 /);
	ui.press("\x1b[C");
	assert.match(ui.render(), /model-0 /);
	assert.equal(fetch.mock.callCount(), 5);
});
