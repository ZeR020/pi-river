import assert from "node:assert/strict";
import test from "node:test";
import { loadAccount, loadUsage, loadWallet, periodRange, type Period } from "./river-console.ts";

const key = "rv_mock-private-1234";
const signal = new AbortController().signal;
const now = new Date(2026, 11, 15, 12, 34, 56);
const range = () => periodRange("Month", now);

test("periods use calendar days, Monday, and month boundaries, including year rollover", () => {
	const starts: Record<Period, Date> = {
		Today: new Date(2026, 11, 15), Yesterday: new Date(2026, 11, 14), Week: new Date(2026, 11, 14),
		Month: new Date(2026, 11, 1), "90 Days": new Date(2026, 8, 17), "365 Days": new Date(2025, 11, 16),
	};
	for (const period of Object.keys(starts) as Period[]) {
		const { start, end } = periodRange(period, now);
		assert.deepEqual(start, starts[period]);
		assert.deepEqual(end, period === "Yesterday" ? starts.Today : now);
	}
	assert.deepEqual(periodRange("Week", new Date(2026, 0, 4, 10)).start, new Date(2025, 11, 29));
});

test("yesterday spans a complete local day even when clocks change", () => {
	const tz = process.env.TZ;
	try {
		process.env.TZ = "America/New_York";
		const { start, end } = periodRange("Yesterday", new Date(2026, 2, 9, 8));
		assert.equal(start.toISOString(), "2026-03-08T05:00:00.000Z");
		assert.equal(end.toISOString(), "2026-03-09T04:00:00.000Z");
		// Santiago skips midnight on this date. Prior dates must still start at 00:00.
		process.env.TZ = "America/Santiago";
		const morning = new Date(2024, 8, 8, 9);
		for (const period of ["Yesterday", "Week", "Month", "90 Days", "365 Days"] as const) {
			assert.equal(periodRange(period, morning).start.getHours(), 0, period);
		}
		assert.equal(periodRange("Yesterday", morning).end.getHours(), 1);
	} finally {
		if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
	}
});

// River CLI's billing_usage_audit_contract.rs: bucket values correspond to series by position.
const value = { prompt_tokens: 100, cached_tokens: 80, completion_tokens: 20, training_tokens: 0, request_count: 4 };
const aggregate = {
	series: [
		{ key: "one", label: "model-one", total_tokens: 240, total_cost_usd: 1.5 },
		{ key: "two", label: "model-two", total_tokens: 120, total_cost_usd: 0.5 },
	],
	buckets: [
		{ values: [value, { ...value, cached_tokens: 20 }] },
		{ values: [value, { prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, training_tokens: 0, request_count: 0 }] },
	],
};

test("one bounded aggregate request returns weighted cache rates, not averages or double-counted tokens", async (t) => {
	const calls: Request[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		calls.push(new Request(url, init));
		return Response.json(aggregate);
	});
	const { data } = await loadUsage(key, range(), signal);
	assert.equal(calls.length, 1);
	const request = calls[0];
	const url = new URL(request.url);
	assert.equal(url.origin + url.pathname, "https://console.river.ai/api/usage/aggregate");
	assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
	assert.equal(request.headers.get("user-agent"), "pi");
	assert.equal(request.redirect, "error");
	assert.equal(url.searchParams.get("group"), "model");
	assert.equal(url.searchParams.get("start"), range().start.toISOString());
	assert.equal(url.searchParams.get("end"), now.toISOString());
	assert.equal(url.searchParams.get("tz"), Intl.DateTimeFormat().resolvedOptions().timeZone);
	assert.equal(data?.total, 360);
	assert.equal(data?.requests, 12);
	assert.equal(data?.hit, 60);
	assert.equal(data?.uncached, 120);
	assert.equal(data?.rows[0].hit, 80);
	assert.equal(data?.rows[0].share, 75);
	assert.equal(data?.cost, 2);
});

test("Other, empty, training-only, zero spend, and invalid reports remain distinguishable", async (t) => {
	let body: unknown = { series: [{ label: "Other", is_other: true, total_tokens: 5, total_cost_usd: 0 }],
		buckets: [{ values: [{ prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, training_tokens: 5, request_count: 1 }] }] };
	t.mock.method(globalThis, "fetch", async () => Response.json(body));
	const { data } = await loadUsage(key, range(), signal);
	assert.equal(data?.training, 5);
	assert.equal(data?.hit, undefined);
	assert.equal(data?.rows[0].share, 100);
	assert.equal(data?.rows[0].other, true);
	body = { series: [], buckets: [] };
	assert.equal((await loadUsage(key, range(), signal)).data?.total, 0);
	for (body of [{}, { ...aggregate, buckets: [{ values: [value] }] }, { ...aggregate, buckets: [{ values: [value, { ...value, cached_tokens: 101 }] }] }]) {
		assert.match((await loadUsage(key, range(), signal)).error ?? "", /Invalid/);
	}
});

test("account data comes from billing, never an arbitrary key owner, and errors are sanitized", async (t) => {
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string) => {
		calls.push(url);
		if (url.endsWith("balance")) return new Response(key, { status: 403 });
		if (url.endsWith("account")) return Response.json({ owner_email: "owner@example.org", low_balance_threshold_usd: 5,
			created_at: "2026-02-01T01:00:00Z", secret: key });
		throw Error(key);
	});
	const wallet = await loadWallet(key, signal);
	const account = await loadAccount(key, signal);
	const usage = await loadUsage(key, range(), signal);
	assert.match(wallet.error ?? "", /403/);
	assert.equal(account.data?.email, "owner@example.org");
	assert.equal(account.data?.alert, 5);
	assert.equal(calls[1], "https://console.river.ai/api/billing/account");
	assert.ok(usage.error);
	assert.ok(!JSON.stringify([wallet, account, usage]).includes(key));
});
