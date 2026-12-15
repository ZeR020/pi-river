import { DynamicBorder, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { Loader, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { loadQuota, periods, type QuotaSnapshot } from "./river-console.ts";

const tabs = ["Balance", "Tokens", "Models", "Account"] as const;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const percent = (hit?: number) => hit === undefined ? "—" : `${Math.round(hit)}%`;

function chips(theme: Theme, labels: readonly string[], selected: number) {
	return "  " + labels.map((label, index) => index === selected
		? theme.bg("selectedBg", theme.fg("accent", theme.bold(` ${label} `)))
		: theme.fg("dim", ` ${label} `)).join("  ");
}

function renderModels(theme: Theme, snap: QuotaSnapshot, index: number, width: number, start: number, size: number) {
	const days = periods[index];
	const report = snap.models[days];
	const lines = [chips(theme, periods.map(n => `${n}d`), index), ""];
	if (!report.data) return [...lines, theme.fg("error", `  ${report.error}`)];
	const { rows, total, cost, shareBy } = report.data;
	if (!rows.length) return [...lines, theme.fg("dim", "  No usage in this period")];
	lines.push(`  ${compact.format(total)} tok  ·  ${usd.format(cost)}  ·  ${shareBy === "spend" ? "Spend" : "Token"} share`, "");
	const nameWidth = Math.min(30, Math.max(12, width - 46));
	const barWidth = Math.max(0, Math.min(18, width - nameWidth - 34));
	const heading = `  ${"MODEL".padEnd(nameWidth)}  ${"TOKENS".padStart(8)}  ${"SPEND".padStart(11)}  SHARE`;
	lines.push(theme.fg("dim", theme.bold(heading)), theme.fg("dim", `  ${"─".repeat(Math.max(0, width - 4))}`));
	for (const row of rows.slice(start, start + size)) {
		const name = row.model.split("/").at(-1) || row.model;
		const short = name.length > nameWidth ? `${name.slice(0, nameWidth - 6)}…${name.slice(-5)}` : name;
		const filled = Math.max(0, Math.min(barWidth, Math.round(row.share * barWidth / 100)));
		const color = row.share >= 50 ? "accent" : row.share >= 20 ? "success" : "dim";
		const bar = theme.fg(color, "█".repeat(filled)) + theme.fg("dim", "░".repeat(barWidth - filled));
		const amounts = `${compact.format(row.total).padStart(8)}  ${usd.format(row.cost).padStart(11)}`;
		const detail = row.event === "training" ? `training ${compact.format(row.training)}`
			: `${row.event === "inference" ? "" : row.event + "  "}in ${compact.format(row.prompt)}  out ${compact.format(row.completion)}  cache ${percent(row.hit)}`;
		lines.push(`  ${theme.fg("accent", theme.bold(short.padEnd(nameWidth)))}  ${amounts}  ${bar} ${percent(row.share)}`,
			theme.fg("dim", `  ${width >= 74 ? " ".repeat(nameWidth + 2) : ""}${detail}`), "");
	}
	return lines;
}

function renderTab(theme: Theme, snap: QuotaSnapshot, tab: Exclude<typeof tabs[number], "Models">, tail: string) {
	const heading = (title: string) => `  ${theme.fg("accent", theme.bold(title))}`;
	const field = (name: string, value: string) => `  ${theme.fg("dim", name.padEnd(12))} ${value}`;
	const error = (message: string) => theme.fg("error", `  ${message}`);
	const { wallet, summary } = snap;
	const w = wallet.data;
	const s = summary.data;
	switch (tab) {
		case "Balance": {
			const lines = [heading("Credits")];
			if (w) {
				lines.push(field("Balance", usd.format(w.balance)), field("Available", usd.format(w.available)));
				if (w.status !== "active") lines.push(error(`Wallet ${w.status} — spending disabled`));
			} else lines.push(error(wallet.error));
			return [...lines, "", heading("Spend (30 days)"), s ? field("Spent", usd.format(s.cost)) : error(summary.error)];
		}
		case "Tokens":
			if (!s) return [error(summary.error)];
			return [heading("Usage (30 days)"), field("Total", compact.format(s.total)), field("Spend", usd.format(s.cost)),
				field("Requests", s.requests.toLocaleString("en-US")), field("Prompt", compact.format(s.prompt)),
				field("Completion", compact.format(s.completion)), field("Cached", compact.format(s.cached)),
				field("Uncached", compact.format(s.uncached)), field("Cache hit", percent(s.hit)),
				...(s.training ? [field("Training", compact.format(s.training))] : []), "",
				theme.fg("dim", "  Per-model → Models tab  (←/→ period)")];
		case "Account":
			if (!w) return [error(wallet.error)];
			return [heading("Account"), field("Scope", w.scope), field("Status", w.status), field("Credit limit", usd.format(w.limit)),
				field("Held", usd.format(w.held)), field("Updated", w.updated ?? "unavailable"), field("API key", tail)];
	}
}

export function registerRiverQuota(pi: ExtensionAPI) {
	pi.registerCommand("river-quota", {
		description: "Show River account balance, billed usage and model statistics",
		async handler(_args, ctx) {
			if (!ctx.hasUI) return ctx.ui.notify("River quota requires interactive Pi", "warning");
			const key = await ctx.modelRegistry.getApiKeyForProvider("river");
			if (!key) return ctx.ui.notify("Use /login river or set RIVER_API_KEY to view quota", "error");
			const tail = `••••${key.length > 8 ? key.slice(-4) : ""}`;
			await ctx.ui.custom<void>((tui, theme, _kb, done) => {
				const border = new DynamicBorder(s => theme.fg("border", s));
				let tab = 0;
				let period = periods.length - 1;
				let snapshot: QuotaSnapshot | undefined;
				let controller: AbortController | undefined;
				let loader: Loader | undefined;
				let start = 0;
				// Reserve room for the frame, tabs, period selector, table header and footer.
				const pageSize = () => Math.max(1, Math.floor((tui.terminal.rows - 15) / 3));
				const lastStart = () => Math.max(0, (snapshot?.models[periods[period]].data?.rows.length ?? 0) - pageSize());
				function dispose() {
					controller?.abort();
					loader?.stop();
				}
				const refresh = () => {
					start = 0;
					dispose();
					snapshot = undefined;
					controller = new AbortController();
					const { signal } = controller;
					loader = new Loader(tui, s => theme.fg("accent", s), s => theme.fg("muted", s), "Fetching River quota...");
					void loadQuota(key, signal).then(result => {
						if (signal.aborted) return;
						loader?.stop();
						snapshot = result;
						tui.requestRender();
					});
				};
				refresh();
				return {
					dispose,
					invalidate() {},
					handleInput(input) {
						if (input === "q" || matchesKey(input, "escape")) { dispose(); done(); return; }
						if (input === "r") { refresh(); return; }
						if (matchesKey(input, "tab")) tab = (tab + 1) % tabs.length;
						else if (matchesKey(input, "shift+tab")) tab = (tab + tabs.length - 1) % tabs.length;
						else if (tabs[tab] === "Models") {
							if (matchesKey(input, "up")) start = Math.max(0, start - 1);
							else if (matchesKey(input, "down")) start = Math.min(lastStart(), start + 1);
							else if (matchesKey(input, "right") || matchesKey(input, "left")) {
								period = (period + (matchesKey(input, "right") ? 1 : -1) + periods.length) % periods.length;
								start = 0;
							}
						}
						tui.requestRender();
					},
					render(width) {
						const lines = [...border.render(width), ` ${theme.fg("accent", theme.bold("River API Quota"))}`];
						const active = tabs[tab];
						if (snapshot) {
							start = Math.min(start, lastStart());
							const body = active === "Models"
								? renderModels(theme, snapshot, period, width, start, pageSize())
								: renderTab(theme, snapshot, active, tail);
							lines.push("", chips(theme, tabs, tab), "", ...body);
						} else if (loader) lines.push(...loader.render(width));
						const hint = active === "Models" ? `  ←/→ period${lastStart() ? "  ↑/↓ scroll" : ""}` : "";
						lines.push("", theme.fg("dim", `  r refresh  q/Esc close  Tab switch${hint}`), ...border.render(width));
						return lines.map(line => truncateToWidth(line, width));
					},
				};
			});
		},
	});
}
