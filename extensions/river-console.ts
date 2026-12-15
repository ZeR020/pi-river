// Read-only account reports: https://console.river.ai/llms.txt
export const periods = [1, 7, 30] as const;
type Period = typeof periods[number];
type Report<T> = { data: T; error?: never } | { error: string; data?: never };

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
	if (data.team_id !== null) label(data.team_id);
	const updated = data.balance_updated_at == null ? undefined : new Date(label(data.balance_updated_at)).toISOString();
	return {
		scope: data.team_id === null ? "Personal" : "Team",
		status: label(data.status), updated,
		balance: amount(data.balance_usd), available: amount(data.available_usd),
		limit: amount(data.credit_limit_usd), held: amount(data.held_usd),
	};
}

function usage(data: Fields, prefix: "total_" | "") {
	const prompt = count(data[`${prefix}prompt_tokens`]);
	const cached = count(data[`${prefix}cached_tokens`]);
	if (cached > prompt) throw Error();
	return {
		prompt, cached, uncached: prompt - cached, hit: prompt ? 100 * cached / prompt : undefined,
		completion: count(data[`${prefix}completion_tokens`]), training: count(data[`${prefix}training_tokens`]),
		total: count(data.total_tokens), cost: amount(data[`${prefix}cost_usd`]),
		requests: count(prefix ? data.total_requests : data.request_count),
	};
}

function modelUsage(body: unknown) {
	if (!Array.isArray(body)) throw Error();
	const models = body.map(item => {
		const data = fields(item);
		return { model: label(data.model_name), event: label(data.event_type), ...usage(data, "") };
	});
	const total = models.reduce((sum, m) => sum + m.total, 0);
	const cost = models.reduce((sum, m) => sum + m.cost, 0);
	const shareBy = cost > 0 ? "spend" : "tokens";
	const rows = models.map(m => ({
		...m, share: cost > 0 ? 100 * m.cost / cost : total ? 100 * m.total / total : 0,
	})).sort((a, b) => b.share - a.share);
	return { rows, total, cost, shareBy };
}

export interface QuotaSnapshot {
	wallet: Report<ReturnType<typeof wallet>>;
	summary: Report<ReturnType<typeof usage>>;
	models: Record<Period, Report<ReturnType<typeof modelUsage>>>;
}

export async function loadQuota(key: string, signal: AbortSignal): Promise<QuotaSnapshot> {
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
	async function read<T>(path: string, parse: (body: unknown) => T): Promise<Report<T>> {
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
	const [balance, summary, day, week, month] = await Promise.all([
		read("billing/balance", wallet),
		read("usage/summary?days=30", body => usage(fields(body), "total_")),
		...periods.map(days => read(`usage/by-model?days=${days}`, modelUsage)),
	]);
	return { wallet: balance, summary, models: { 1: day, 7: week, 30: month } };
}
