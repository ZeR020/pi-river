import { DynamicBorder, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Loader, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import { calendarPeriods, loadAccount, loadUsage, loadWallet, periodRange, type Period, type Report, type Usage } from "./river-console.ts";
import { dashboard, tabs, type DashboardState } from "./river-dashboard.ts";

export function registerRiverQuota(pi: ExtensionAPI) {
	pi.registerCommand("river-quota", {
		description: "Show River account balance, billed usage and model statistics",
		async handler(_args, ctx) {
			if (!ctx.hasUI) return ctx.ui.notify("River quota requires interactive Pi", "warning");
			const key = await ctx.modelRegistry.getApiKeyForProvider("river");
			if (!key) return ctx.ui.notify("Use /login river or set RIVER_API_KEY to view quota", "error");
			await ctx.ui.custom<void>((tui, theme, _kb, done) => {
				const border = new DynamicBorder(s => theme.fg("border", s));
				const state: DashboardState = {
					tab: "Overview", period: "Month", asOf: new Date(), scroll: 0,
					maskedKey: key.length > 8 ? `${key.startsWith("rv_") ? "rv_" : ""}••••${key.slice(-4)}` : "••••",
				};
				let controller = new AbortController();
				let loader: Loader | undefined;
				let maxScroll = 0;
				// Cache promises too: switching back during a slow request shouldn't send another one.
				const reports = new Map<Period, Promise<Report<Usage>>>();
				let wallet = loadWallet(key, controller.signal);
				let account: ReturnType<typeof loadAccount> | undefined;

				const update = async () => {
					const { signal } = controller;
					const { period, tab } = state;
					if (tab === "Account") {
						const balance = await wallet;
						if (signal.aborted || state.tab !== tab) return;
						state.wallet = balance;
						// The account endpoint can open a wallet. Only read after a successful balance lookup.
						if (balance.data) {
							account ??= loadAccount(key, signal);
							const details = await account;
							if (signal.aborted) return;
							state.account = details;
						}
					} else {
						let report = reports.get(period);
						if (!report) {
							report = loadUsage(key, periodRange(period, state.asOf), signal);
							reports.set(period, report);
						}
						const [balance, usage] = await Promise.all([wallet, report]);
						if (signal.aborted || state.period !== period) return;
						state.wallet = balance;
						state.usage = usage;
					}
					if (state.tab !== tab) return;
					loader?.stop();
					loader = undefined;
					tui.requestRender();
				};

				function display() {
					state.scroll = maxScroll = 0;
					loader?.stop();
					loader = undefined;
					const ready = state.tab === "Account" ? state.account || state.wallet?.error : state.usage;
					if (!ready) {
						loader = new Loader(tui, s => theme.fg("accent", s), s => theme.fg("muted", s), "Fetching River reports…");
						void update();
					}
					tui.requestRender();
				}
				function dispose() {
					controller.abort();
					loader?.stop();
				}
				display();
				return {
					dispose,
					invalidate() {},
					handleInput(input) {
						if (input === "q" || matchesKey(input, "escape")) { dispose(); done(); return; }
						if (input === "r") {
							dispose();
							controller = new AbortController();
							state.asOf = new Date();
							state.wallet = state.account = state.usage = undefined;
							reports.clear();
							account = undefined;
							wallet = loadWallet(key, controller.signal);
						} else if (matchesKey(input, "tab") || matchesKey(input, "shift+tab")) {
							const step = matchesKey(input, "tab") ? 1 : -1;
							state.tab = tabs[(tabs.indexOf(state.tab) + step + tabs.length) % tabs.length];
						} else if (state.tab !== "Account" && (matchesKey(input, "right") || matchesKey(input, "left"))) {
							const step = matchesKey(input, "right") ? 1 : -1;
							const length = calendarPeriods.length;
							state.period = calendarPeriods[(calendarPeriods.indexOf(state.period) + step + length) % length];
							state.usage = undefined;
						} else if (matchesKey(input, "up") || matchesKey(input, "down")) {
							state.scroll = Math.min(maxScroll, Math.max(0, state.scroll + (matchesKey(input, "down") ? 1 : -1)));
							tui.requestRender();
							return;
						} else return;
						display();
					},
					render(width) {
						const view = dashboard(theme, state, Math.min(width, 104), tui.terminal.rows - 2, loader?.render(Math.max(1, width - 4)));
						maxScroll = view.maxScroll;
						state.scroll = Math.min(state.scroll, maxScroll);
						return [...border.render(width), ...view.lines, ...border.render(width)].map(line => truncateToWidth(line, width));
					},
				};
			});
		},
	});
}
