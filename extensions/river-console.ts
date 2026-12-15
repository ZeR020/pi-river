// Read-only account reports: https://console.river.ai/llms.txt
export const calendarPeriods = ["Today", "Yesterday", "Week", "Month", "90 Days", "365 Days"] as const;
export type Period = typeof calendarPeriods[number];
export type Report<T> = { data: T; error?: never } | { error: string; data?: never };

// Calendar arithmetic keeps local midnight on both sides of a DST transition.
export function periodRange(period: Period, now: Date) {
	// A midnight clock jump can normalize today's midnight to 01:00. Construct
	// each boundary from its own calendar date rather than copying that hour.
	const midnight = (day: number) => new Date(now.getFullYear(), now.getMonth(), day);
	const day = now.getDate();
	const first: Record<Period, number> = {
		Today: day, Yesterday: day - 1, Week: day - (now.getDay() + 6) % 7,
		Month: 1, "90 Days": day - 89, "365 Days": day - 364,
	};
	return { start: midnight(first[period]), end: period === "Yesterday" ? midnight(day) : now };
}

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
	return value as Fields;
}

function amount(value: unknown): number {
	if (typeof value !== "number" || !Number.isFinite(value)) throw Error();
	return value;
}

function count(value: unknown): number {
	const n = amount(value);
	if (!Number.isSafeInteger(n) || n < 0) throw Error();
	return n;
}

function label(value: unknown): string {
	if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f-\x9f]/.test(value)) throw Error();
	return value;
}

function wallet(body: unknown) {
	const data = fields(body);
	const teamId = data.team_id === null ? undefined : label(data.team_id);
	const updated = data.balance_updated_at == null ? undefined : new Date(label(data.balance_updated_at)).toISOString();
	return {
		scope: teamId ? "Team" : "Personal", teamId,
		status: label(data.status), updated,
		balance: amount(data.balance_usd), available: amount(data.available_usd),
		limit: amount(data.credit_limit_usd), held: amount(data.held_usd),
	};
}

function account(body: unknown) {
	const data = fields(body);
	const owner = data.owner_email;
	return {
		email: typeof owner === "string" && /^[^\s@]+@[^\s@]+$/.test(owner) ? label(owner) : undefined,
		accountId: data.account_id == null ? undefined : label(data.account_id),
		alert: data.low_balance_threshold_usd == null ? undefined : amount(data.low_balance_threshold_usd),
		created: data.created_at == null ? undefined : new Date(label(data.created_at)).toISOString(),
	};
}

function counters() {
	return { prompt: 0, completion: 0, cached: 0, training: 0, requests: 0 };
}

function cacheStats({ prompt, cached }: ReturnType<typeof counters>) {
	return { uncached: prompt - cached, hit: prompt ? 100 * cached / prompt : undefined };
}

function aggregate(body: unknown) {
	const { series, buckets } = fields(body);
	if (!Array.isArray(series) || !Array.isArray(buckets)) throw Error();
	const models = series.map(item => {
		const data = fields(item);
		const other = data.is_other === true;
		return { model: other ? "Other" : label(data.label), other, total: count(data.total_tokens),
			cost: amount(data.total_cost_usd), ...counters() };
	});
	// River's bucket values are positional, not keyed by model name. Keep the
	// original series order until all the buckets have been accumulated.
	const totals = { ...counters(), total: 0, cost: 0 };
	for (const bucket of buckets) {
		const { values } = fields(bucket);
		if (!Array.isArray(values) || values.length !== models.length) throw Error();
		values.forEach((item, index) => {
			const data = fields(item);
			const prompt = count(data.prompt_tokens);
			const cached = count(data.cached_tokens);
			if (cached > prompt) throw Error();
			const model = models[index];
			model.prompt += prompt;
			model.cached += cached;
			model.completion += count(data.completion_tokens);
			model.training += count(data.training_tokens);
			model.requests += count(data.request_count);
		});
	}
	for (const model of models) {
		if (model.prompt + model.completion + model.training !== model.total) throw Error();
		totals.total += model.total;
		totals.cost += model.cost;
		totals.requests += model.requests;
		totals.prompt += model.prompt;
		totals.completion += model.completion;
		totals.training += model.training;
		totals.cached += model.cached;
	}
	const rows = models.map(model => ({
		...model, ...cacheStats(model),
		share: totals.cost > 0 ? 100 * model.cost / totals.cost : totals.total ? 100 * model.total / totals.total : 0,
	})).sort((a, b) => b.share - a.share);
	return { ...totals, ...cacheStats(totals), rows };
}

export type Usage = ReturnType<typeof aggregate>;
export type Wallet = ReturnType<typeof wallet>;
export type Account = ReturnType<typeof account>;

async function request<T>(key: string, signal: AbortSignal, path: string, parse: (body: unknown) => T): Promise<Report<T>> {
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
	try {
		const response = await fetch(`https://console.river.ai/api/${path}`, {
			headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": "pi" },
			signal: deadline, redirect: "error",
		});
		if (!response.ok) {
			await response.body?.cancel();
			const hint = response.status === 401 ? "; check /login river" : "";
			return { error: `River Console: HTTP ${response.status}${hint}` };
		}
		try {
			return { data: parse(await response.json()) };
		} catch {
			return { error: "Invalid River Console report" };
		}
	} catch {
		return { error: deadline.aborted ? "River Console request timed out or cancelled" : "Cannot reach River Console" };
	}
}

export function loadWallet(key: string, signal: AbortSignal) {
	return request(key, signal, "billing/balance", wallet);
}

export function loadAccount(key: string, signal: AbortSignal) {
	return request(key, signal, "billing/account", account);
}

export async function loadUsage(key: string, range: ReturnType<typeof periodRange>, signal: AbortSignal): Promise<Report<Usage>> {
	const { start, end } = range;
	if (start.getTime() === end.getTime()) return { data: aggregate({ series: [], buckets: [] }) };
	const query = new URLSearchParams({
		start: start.toISOString(), end: end.toISOString(), group: "model", bucket: "month",
		tz: Intl.DateTimeFormat().resolvedOptions().timeZone, limit: "20",
	});
	return request(key, signal, `usage/aggregate?${query}`, aggregate);
}
