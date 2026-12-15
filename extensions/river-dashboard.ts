import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { calendarPeriods, periodRange, type Account, type Period, type Report, type Usage, type Wallet } from "./river-console.ts";

export const tabs = ["Overview", "Tokens", "Models", "Account"] as const;
export interface DashboardState {
	tab: typeof tabs[number];
	period: Period;
	asOf: Date;
	maskedKey: string;
	scroll: number;
	wallet?: Report<Wallet>;
	account?: Report<Account>;
	usage?: Report<Usage>;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric" });
const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const pct = (n?: number) => n === undefined ? "—" : `${Math.round(n)}%`;
function money(n: number, precise = false) {
	if (n > 0 && n < 0.0001) return "<$0.0001";
	const decimals = precise || (n !== 0 && Math.abs(n) < 0.01) ? 4 : 2;
	return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function navigation(theme: Theme, items: readonly string[], current: string, width: number) {
	const active = theme.bg("selectedBg", theme.fg("accent", theme.bold(` ${current} `)));
	const line = items.map(item => item === current ? active : theme.fg("muted", ` ${item} `)).join("  ");
	return visibleWidth(line) <= width ? line : `‹ ${active} ›`;
}

function bar(theme: Theme, percentage: number, size: number, color: "accent" | "success") {
	const filled = Math.max(0, Math.min(size, Math.round(size * percentage / 100)));
	return theme.fg(color, "█".repeat(filled)) + theme.fg("dim", "░".repeat(size - filled));
}

function modelTable(theme: Theme, usage: Usage, width: number) {
	const { rows } = usage;
	if (!rows.length) return { header: [], body: [theme.fg("muted", "No usage in this period")] };
	const share = usage.cost > 0 ? "Cost share" : "Token share";
	const names = rows.map(row => row.model.split("/").at(-1) || row.model);
	const spendWidth = Math.max(8, ...rows.map(row => money(row.cost).length));
	const training = usage.training > 0;
	const numbers = (input: string, output: string, cache: string, spend: string, train: string) =>
		`${input.padStart(8)}  ${output.padStart(8)}${training ? `  ${train.padStart(8)}` : ""}  ${cache.padStart(5)}  ${spend.padStart(spendWidth)}`;
	const labels = numbers("Input", "Output", "Cache", "Spend", "Train");
	const nameWidth = Math.min(34, Math.max(14, ...names.map(visibleWidth)), width - labels.length - 16);
	const body: string[] = [];
	if (nameWidth < 13) {
		// Narrow terminals keep the amount next to the model rather than clipping it off the right edge.
		rows.forEach((row, i) => {
			const amount = money(row.cost);
			const space = Math.max(1, width - amount.length - 1);
			body.push(`${theme.bold(truncateToWidth(names[i], space, "…", true))} ${amount}`);
			const details = [`In ${compact.format(row.prompt)}`, `Out ${compact.format(row.completion)}`, `Cache ${pct(row.hit)}`,
				...(row.training ? [`Train ${compact.format(row.training)}`] : []), `${share} ${pct(row.share)}`];
			body.push(...wrapTextWithAnsi(theme.fg("muted", details.join("  ")), width), "");
		});
		return { header: [], body };
	}
	const size = Math.min(16, width - nameWidth - labels.length - 9);
	const header = [theme.fg("muted", `${"Model".padEnd(nameWidth)}  ${labels}  ${share}`), theme.fg("dim", "─".repeat(width))];
	rows.forEach((row, i) => {
		const name = names[i];
		const short = visibleWidth(name) <= nameWidth ? name : truncateToWidth(name, nameWidth - 5) + name.slice(-5);
		const values = numbers(compact.format(row.prompt), compact.format(row.completion), pct(row.hit), money(row.cost), compact.format(row.training));
		body.push(`${theme.bold(truncateToWidth(short, nameWidth, "…", true))}  ${values}  ${bar(theme, row.share, size, "accent")} ${pct(row.share).padStart(4)}`);
	});
	return { header, body };
}

export function dashboard(theme: Theme, state: DashboardState, columns: number, height: number, loading?: string[]) {
	const { tab, period, asOf, maskedKey } = state;
	const width = Math.max(1, columns - 4);
	const title = (text: string) => theme.fg("accent", theme.bold(text));
	const muted = (text: string) => theme.fg("muted", text);
	const heading = [title("River AI"), "", navigation(theme, tabs, tab, width)];
	const body: string[] = [];
	const wallet = state.wallet?.data;
	const usage = state.usage?.data;
	const account = state.account?.data;
	if (tab !== "Account") {
		const { start, end } = periodRange(period, asOf);
		const through = period === "Yesterday" ? start : end;
		const dates = date.formatRange(start, through).replaceAll(" ", " ");
		if (width >= dates.length + 12) heading[0] += " ".repeat(width - dates.length - 8) + muted(dates);
		else heading.push(...wrapTextWithAnsi(muted(dates), width));
		if (height >= 21) heading.push("");
		heading.push(navigation(theme, calendarPeriods, period, width));
		if (wallet && wallet.status !== "active") heading.push(theme.fg("error", `Wallet ${wallet.status} — spending disabled`));
	}
	heading.push("");
	const field = (name: string, value: string) => {
		const left = name.padEnd(Math.min(24, Math.max(17, Math.floor(width / 3))));
		if (left.length + 2 + visibleWidth(value) <= width) body.push(`${muted(left)}  ${value}`);
		else body.push(muted(name), ...wrapTextWithAnsi(value, width));
	};
	const metrics = (items: [string, string][]) => {
		const size = Math.floor(width / items.length);
		if (items.some(([label, value]) => Math.max(label.length, visibleWidth(value)) + 2 > size)) {
			for (const [label, value] of items) field(label, theme.bold(value));
		} else {
			body.push(muted(items.map(([name]) => name.toUpperCase().padEnd(size)).join("")),
				items.map(([, value]) => theme.bold(value) + " ".repeat(size - visibleWidth(value))).join(""));
		}
		body.push("", theme.fg("dim", "─".repeat(width)), "");
	};
	const error = (message: string) => body.push(...wrapTextWithAnsi(theme.fg("error", message), width));
	if (loading) body.push(...loading);
	else if (tab === "Account") {
		if (wallet) {
			field("Account type", wallet.scope);
			if (wallet.teamId) field("Team ID", wallet.teamId);
			else {
				if (account?.email) field("Email", account.email);
				if (account?.accountId) field("Account ID", account.accountId);
			}
			field("Status", theme.fg(wallet.status === "active" ? "success" : "error", `● ${wallet.status}`));
		} else if (state.wallet?.error) error(state.wallet.error);
		body.push("", title("Authentication"));
		field("API key", maskedKey);
		if (wallet && (wallet.limit || wallet.held || wallet.updated || account?.alert || account?.created)) {
			body.push("", title("Billing"));
			if (wallet.limit) field("Credit limit", money(wallet.limit));
			if (wallet.held) field("Held funds", money(wallet.held));
			if (account?.alert) field("Low balance alert", money(account.alert));
			if (account?.created) field("Wallet opened", date.format(new Date(account.created)));
			if (wallet.updated) {
				const updated = new Date(wallet.updated);
				field("Balance updated", `${date.format(updated)} · ${time.format(updated)}`);
			}
		}
		if (state.account?.error) error(state.account.error);
	} else if (tab === "Overview") {
		// Show extra precision only where rounding would make two different wallet amounts look identical.
		const walletMoney = wallet && wallet.available !== wallet.balance && money(wallet.balance) === money(wallet.available)
			? (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 })
			: money;
		metrics([
			["Balance", wallet ? theme.fg("success", walletMoney(wallet.balance)) : "—"],
			["Spent", usage ? theme.fg("warning", money(usage.cost)) : "—"],
			["Requests", usage?.requests.toLocaleString("en-US") ?? "—"],
		]);
		if (state.wallet?.error) error(state.wallet.error);
		if (wallet && wallet.available !== wallet.balance) {
			field("Available", walletMoney(wallet.available));
			const adjustments = [wallet.limit && `+ ${money(wallet.limit)} credit`, wallet.held && `− ${money(wallet.held)} held`];
			body.push(...wrapTextWithAnsi(muted(adjustments.filter(Boolean).join("  ")), width), "");
		}
		if (usage) {
			field("Total tokens", compact.format(usage.total));
			const grouped = usage.rows.some(row => row.other);
			field("Models used", grouped ? `${usage.rows.length - 1}+` : String(usage.rows.length));
			if (usage.requests) field("Avg. cost / request", money(usage.cost / usage.requests, true));
		}
		if (state.usage?.error) error(state.usage.error);
	} else if (!usage) error(state.usage?.error ?? "Usage unavailable");
	else if (tab === "Tokens") {
		metrics([["Total tokens", compact.format(usage.total)], ["Input", compact.format(usage.prompt)], ["Output", compact.format(usage.completion)]]);
		if (usage.training) field("Training", compact.format(usage.training));
		body.push(title("Cache efficiency"));
		if (usage.hit === undefined) body.push(muted("No input tokens in this period"));
		else {
			body.push(`${bar(theme, usage.hit, Math.max(1, Math.min(54, width - 8)), "success")}  ${pct(usage.hit)}`, "");
			field("Cached", compact.format(usage.cached));
			field("Uncached", compact.format(usage.uncached));
		}
	} else {
		const table = modelTable(theme, usage, width);
		heading.push(...table.header);
		body.push(...table.body);
	}
	const room = Math.max(1, height - heading.length - 2);
	const maxScroll = Math.max(0, body.length - room);
	const start = Math.min(maxScroll, state.scroll);
	const controls = ["Tab Switch", ...(tab === "Account" ? [] : ["←/→ Period"]), ...(maxScroll ? ["↑/↓ Scroll"] : []), "R Refresh", "Esc Close"];
	const hint = controls.join("    ");
	const footer = visibleWidth(hint) <= width ? hint : `Tab  ${tab === "Account" ? "" : "←/→  "}${maxScroll ? "↑/↓  " : ""}R  Esc`;
	const stamp = `As of ${time.format(asOf)}`;
	const gap = width - visibleWidth(footer) - visibleWidth(stamp);
	const status = !loading && gap >= 4 ? footer + " ".repeat(gap) + stamp : footer;
	const lines = [...heading, ...body.slice(start, start + room), "", muted(status)];
	return { maxScroll, lines: lines.map(line => `  ${line}`) };
}
