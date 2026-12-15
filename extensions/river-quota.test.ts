import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, RegisteredCommand } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import registerRiver from "./river.ts";

// Also suppress provider discovery when this test file runs outside test.sh.
process.env.PI_OFFLINE = "1";

const key = "rv_mock-private-1234";
const wallet = {
	team_id: null as string | null, status: "active", balance_usd: 16.067209, credit_limit_usd: 0, held_usd: 0,
	available_usd: 16.067209, balance_updated_at: "2026-11-01T12:00:00Z",
};
const account = { owner_email: "user@example.org", account_id: "id-321", low_balance_threshold_usd: 5,
	created_at: "2026-02-01T00:00:00Z" };
function report(size = 1, cost = 1.504) {
	return {
		series: Array.from({ length: size }, (_, i) => ({ label: size === 1 ? "deepseek-ai/DeepSeek-V4.1-Flash-1214" : `model-${i}`,
			key: `model-${i}`, total_tokens: 120, total_cost_usd: cost / (i + 1) })),
		buckets: [{ values: Array.from({ length: size }, () => ({ prompt_tokens: 100, cached_tokens: 75,
			completion_tokens: 20, training_tokens: 0, request_count: 3 })) }],
	};
}
function mockConsole(t: TestContext, balance = wallet, usage = report()) {
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string) => {
		const path = new URL(url).pathname;
		calls.push(path);
		if (path === "/api/billing/balance") return Response.json(balance);
		if (path === "/api/billing/account") return Response.json(account);
		if (path === "/api/usage/aggregate") return Response.json(usage);
		throw Error("Unexpected endpoint");
	});
	return calls;
}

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

test("Overview avoids duplicate funds, technical labels and six-decimal noise", async (t) => {
	const calls = mockConsole(t);
	const ui = await openPanel(t);
	await tick();
	const view = ui.render();
	assert.match(view, /Overview +Tokens +Models +Account/);
	assert.match(view, /Today +Yesterday +Week +Month +90 Days +365 Days/);
	assert.equal(view.match(/\$16\.07/g)?.length, 1);
	assert.match(view, /\$1\.50\b/);
	assert.match(view, /As of \d{1,2}:\d\d/);
	assert.match(view, /\$0\.5013/);
	assert.doesNotMatch(view, /Available|Personal|16\.067209|Account type|All Time/);
	assert.deepEqual(calls.sort(), ["/api/billing/balance", "/api/usage/aggregate"]);
	ui.press("q");
	assert.ok(ui.closed());
});

test("period selection follows tabs, loads once, refresh preserves the tab and selected range", async (t) => {
	const calls = mockConsole(t);
	const ui = await openPanel(t);
	await tick();
	assert.match(ui.render(48), /Month/);
	ui.press("\x1b[D");
	await tick();
	ui.press("\t");
	assert.match(ui.render(48), /Week/);
	assert.match(ui.render(), /Cache efficiency/);
	assert.match(ui.render(), /█.*75%/);
	assert.match(ui.render(), /Uncached +25/);
	assert.doesNotMatch(ui.render(), /Spend|Spent|Requests|\$/);
	ui.press("\t");
	const model = ui.render().split("\n").find(line => line.includes("-1214"));
	assert.match(model ?? "", /100 +20 +75% +\$1\.50 +█.*100%/);
	assert.doesNotMatch(ui.render(), /shared_inference|deepseek-ai/);
	ui.press("\x1b[C");
	await tick();
	assert.equal(calls.length, 3);
	ui.press("r");
	await tick();
	assert.match(ui.render(48), /Month/);
	assert.match(ui.render(), /-1214/);
	assert.equal(calls.length, 5);
	for (const width of [24, 40, 58, 70, 90, 130]) {
		const view = ui.render(width);
		assert.ok(view.split("\n").every(line => visibleWidth(line) <= width));
		assert.match(view, /\$1\.50/);
	}
});

test("Account loads lazily and shows only attributed fields, masked key and local dates", async (t) => {
	const calls = mockConsole(t);
	const ui = await openPanel(t);
	await tick();
	ui.press("\x1b[Z");
	await tick();
	const view = ui.render();
	assert.match(view, /Personal/);
	assert.match(view, /user@example\.org/);
	assert.match(view, /id-321/);
	assert.match(view, /rv_••••1234/);
	assert.match(view, /Low balance alert +\$5\.00/);
	const localDate = new Date(wallet.balance_updated_at).toLocaleDateString("en-US", { dateStyle: "medium" });
	assert.ok(view.includes(localDate));
	assert.doesNotMatch(view, /private|Credit limit|Held|Yesterday|Period|T12:00|2026-11/);
	ui.press("\x1b[D"); ui.press("\t"); ui.press("\x1b[Z");
	await tick();
	assert.equal(calls.filter(path => path.endsWith("account")).length, 1);
});

test("unequal balances explain adjustments and team accounts never display a member email", async (t) => {
	mockConsole(t, { ...wallet, team_id: "team-1", balance_usd: 10, available_usd: 9, credit_limit_usd: 2, held_usd: 3 });
	const ui = await openPanel(t);
	await tick();
	assert.match(ui.render(), /Available +\$9\.00/);
	assert.match(ui.render(), /\$2\.00 credit.*\$3\.00 held/);
	ui.press("\x1b[Z");
	await tick();
	assert.match(ui.render(), /Team ID +team-1/);
	assert.doesNotMatch(ui.render(), /user@example|id-321/);
	assert.match(ui.render(), /Credit limit +\$2\.00/);
});

test("refresh and Escape cancel pending reports and ignore late results", async (t) => {
	const signals: AbortSignal[] = [];
	let resolve!: () => void;
	const pending = new Promise<void>(done => { resolve = done; });
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		signals.push(init.signal!);
		if (signals.length <= 2) await pending;
		else if (url.includes("balance")) return new Response(key, { status: 401 });
		return Response.json(url.includes("balance") ? wallet : report());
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
	assert.match(ui.render(), /\$1\.50/);
	ui.press("\x1b");
	assert.ok(ui.closed());
	assert.ok(signals[3].aborted);
});

test("long model reports keep the highest spend visible and allow scrolling without new requests", async (t) => {
	const calls = mockConsole(t, { ...wallet, status: "frozen" }, report(25, 0));
	const ui = await openPanel(t);
	await tick();
	assert.match(ui.render(), /frozen/);
	ui.press("\x1b[Z");
	await tick();
	assert.match(ui.render(), /Personal/);
	ui.press("\x1b[Z");
	assert.ok(ui.render().split("\n").length <= 24);
	assert.match(ui.render(), /model-0 /);
	assert.match(ui.render(), /token share/i);
	for (let i = 0; i < 25; i++) ui.press("\x1b[B");
	assert.match(ui.render(), /model-24 /);
	ui.press("\x1b[C");
	await tick();
	assert.match(ui.render(), /model-0 /);
	assert.equal(calls.length, 4);
});

test("a delayed period cannot replace a newer selection, and failed wallet lookups never open an account", async (t) => {
	let resolve!: () => void;
	const pending = new Promise<void>(done => { resolve = done; });
	let queries = 0;
	let accountCalls = 0;
	t.mock.method(globalThis, "fetch", async (url: string) => {
		if (url.includes("balance")) return new Response(null, { status: 403 });
		if (url.includes("account")) { accountCalls++; return Response.json(account); }
		const index = ++queries;
		if (index === 1) await pending;
		return Response.json(report(1, index));
	});
	const ui = await openPanel(t);
	ui.press("\x1b[C");
	await tick();
	resolve();
	await tick();
	assert.match(ui.render(), /\$2\.00/);
	assert.doesNotMatch(ui.render(), /\$1\.00/);
	ui.press("\x1b[Z");
	await tick();
	assert.match(ui.render(), /403/);
	assert.equal(accountCalls, 0);
});

test("sub-cent differences never produce two identical displayed amounts", async (t) => {
	mockConsole(t, { ...wallet, balance_usd: 10, available_usd: 9.999, held_usd: 0.001 });
	const ui = await openPanel(t);
	await tick();
	assert.match(ui.render(), /Available +\$9\.999/);
});

test("narrow calendar ranges include both years", async (t) => {
	mockConsole(t);
	t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 15, 12) });
	const ui = await openPanel(t);
	ui.press("\x1b[C"); ui.press("\x1b[C");
	await tick();
	assert.match(ui.render(24), /2025[\s\S]*2026/);
});

test("after widening the terminal, Up immediately moves away from the last row", async (t) => {
	mockConsole(t, wallet, report(20));
	const ui = await openPanel(t);
	await tick();
	ui.press("\t"); ui.press("\t");
	ui.render(42);
	for (let i = 0; i < 120; i++) ui.press("\x1b[B");
	assert.match(ui.render(90), /model-19 /);
	ui.press("\x1b[A");
	assert.doesNotMatch(ui.render(90), /model-19 /);
});
