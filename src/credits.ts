/**
 * Credit usage: premium-interaction credits of the signed-in Copilot
 * account, shown in the footer and through /copilot-credits. Read from
 * GitHub's own quota endpoint (the same data VS Code shows).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AUTO_TIMEOUT_MS, clientProfile, config, log, readCreds } from "./shared.js";
import { ui } from "./ui.js";

// ---------------------------------------------------------------------------
// Credit balance: premium-interaction credits of the signed-in account
// ---------------------------------------------------------------------------

/** Quota data of GET /copilot_internal/user — the same numbers VS Code shows. */
export type CreditQuota = { used: number; entitlement: number; remaining: number; percentRemaining: number; overagePermitted: boolean };
export type CreditSnapshot = { plan?: string; resetDate?: string; premium?: CreditQuota; chatUnlimited?: boolean; completionsUnlimited?: boolean };

const CREDITS_CACHE_MS = 60_000;
let creditsSnapshot: CreditSnapshot | undefined;
let creditsFetchedAt = 0;
let creditsInflight: Promise<CreditSnapshot | undefined> | undefined;

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseCreditQuota(data: unknown): CreditQuota | undefined {
	if (!data || typeof data !== "object") return undefined;
	const d = data as Record<string, unknown>;
	const used = finiteNumber(d.credits_used);
	const entitlement = finiteNumber(d.entitlement);
	const remaining = finiteNumber(d.remaining);
	const percentRemaining = finiteNumber(d.percent_remaining);
	if (used === undefined || entitlement === undefined || remaining === undefined || percentRemaining === undefined) return undefined;
	return { used, entitlement, remaining, percentRemaining, overagePermitted: d.overage_permitted === true };
}

function parseCreditSnapshot(data: unknown): CreditSnapshot | undefined {
	if (!data || typeof data !== "object") return undefined;
	const snapshots = (data as Record<string, unknown>).quota_snapshots;
	if (!snapshots || typeof snapshots !== "object") return undefined;
	const byId = snapshots as Record<string, unknown>;
	const snap: CreditSnapshot = {};
	const plan = (data as Record<string, unknown>).copilot_plan;
	if (typeof plan === "string") snap.plan = plan;
	const reset = (data as Record<string, unknown>).quota_reset_date;
	if (typeof reset === "string") snap.resetDate = reset;
	const premium = parseCreditQuota(byId.premium_interactions);
	if (premium) snap.premium = premium;
	if (byId.chat && typeof byId.chat === "object") snap.chatUnlimited = (byId.chat as Record<string, unknown>).unlimited === true;
	if (byId.completions && typeof byId.completions === "object") snap.completionsUnlimited = (byId.completions as Record<string, unknown>).unlimited === true;
	return snap;
}

/**
 * Credit usage of the signed-in Copilot account. The quota endpoint lives on
 * api.github.com and wants the stored GitHub OAuth token (the short-lived
 * Copilot API token is rejected there), so this is separate from ensureToken().
 * Cached briefly so per-turn refreshes never hammer the endpoint; failures are
 * soft and only aggregate numbers are ever logged.
 */
export async function fetchCredits(fresh = false): Promise<CreditSnapshot | undefined> {
	if (!fresh && creditsSnapshot && Date.now() - creditsFetchedAt < CREDITS_CACHE_MS) return creditsSnapshot;
	if (creditsInflight) return creditsInflight;
	creditsInflight = (async () => {
		const creds = await readCreds();
		if (!creds?.refresh) {
			log("credits: no stored GitHub OAuth token for the quota endpoint");
			return undefined;
		}
		const res = await fetch("https://api.github.com/copilot_internal/user", {
			headers: {
				Accept: "application/json",
				Authorization: `Bearer ${creds.refresh}`,
				"X-GitHub-Api-Version": "2025-04-01",
				...clientProfile.github,
			},
			signal: AbortSignal.timeout(AUTO_TIMEOUT_MS),
		}).catch(() => undefined);
		if (!res || !res.ok) {
			log(`credits fetch non-ok: ${res?.status}`);
			return undefined;
		}
		const snap = parseCreditSnapshot(await res.json().catch(() => undefined));
		if (snap) {
			creditsSnapshot = snap;
			creditsFetchedAt = Date.now();
			log(`credits: used=${snap.premium?.used ?? "?"} remaining=${snap.premium?.remaining ?? "?"} of=${snap.premium?.entitlement ?? "?"} reset=${snap.resetDate ?? "?"}`);
		}
		return snap;
	})().finally(() => {
		creditsInflight = undefined;
	});
	return creditsInflight;
}

/** Powerline status format: used of total, then percent left. */
export function creditsStatusText(s: CreditSnapshot | undefined): string | undefined {
	const p = s?.premium;
	if (!p) return undefined;
	return `${p.used.toLocaleString("en-US")}/${p.entitlement.toLocaleString("en-US")} · ${Math.round(p.percentRemaining)}% left`;
}

export function creditsReport(s: CreditSnapshot): string {
	const lines: string[] = [];
	if (s.plan) lines.push(`Copilot plan: ${s.plan}`);
	const p = s.premium;
	if (p) {
		lines.push(`Credits used: ${p.used.toLocaleString("en-US")} of ${p.entitlement.toLocaleString("en-US")} (${Math.round(p.percentRemaining)}% left)`);
		lines.push(`Credits remaining: ${p.remaining.toLocaleString("en-US")}${p.overagePermitted ? " (overage permitted)" : ""}`);
	} else {
		lines.push("Credits: not metered for this account");
	}
	if (s.chatUnlimited) lines.push("Chat requests: unlimited");
	if (s.completionsUnlimited) lines.push("Code completions: unlimited");
	if (s.resetDate) lines.push(`Allowance resets: ${s.resetDate}`);
	return lines.join("\n");
}

/** True for the Copilot providers whose usage bills against the credit allowance. */
export function isCopilotModel(model: { provider?: string } | undefined): boolean {
	return typeof model?.provider === "string" && model.provider.startsWith("github-copilot");
}

/**
 * Best-effort status refresh, gated on the active model: Copilot models show
 * the credit status in the bar; other models clear it so the powerline
 * `copilot-credits` custom item hides (dollars stay meaningful there).
 * Fire-and-forget at call sites; never throws into the host.
 */
export async function refreshCreditsStatus(model?: { provider?: string }): Promise<void> {
	if (config.credits === false) return;
	if (model && !isCopilotModel(model)) {
		ui.status?.("copilot-credits", undefined);
		return;
	}
	try {
		const snap = await fetchCredits();
		const text = creditsStatusText(snap);
		if (text) ui.status?.("copilot-credits", text);
	} catch {
		// Best-effort: never throw into the host.
	}
}

// /copilot-credits: fresh credit usage for the signed-in account.
export function registerCreditsCommand(pi: ExtensionAPI): void {
	pi.registerCommand("copilot-credits", {
		description: "Show Copilot credit usage and remaining",
		handler: async (_args, ctx) => {
			const snap = await fetchCredits(true);
			if (!snap) {
				ctx.ui.notify("Copilot credits unavailable: no stored Copilot OAuth login, or the quota endpoint failed. Run /login and select GitHub Copilot.", "warning");
				return;
			}
			const status = creditsStatusText(snap);
			if (status) ctx.ui.setStatus("copilot-credits", status);
			ctx.ui.notify(creditsReport(snap), "info");
		},
	});
}
