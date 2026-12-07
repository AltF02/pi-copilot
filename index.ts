/**
 * pi-copilot-qol - GitHub Copilot quality-of-life extensions for pi
 * ==================================================================
 *
 * One package, Copilot-focused feature modules under ./src:
 *
 *  - ./src/auto.ts    `github-copilot-auto/*` (Auto tiers) and the opt-in
 *                      `github-copilot-fusion/*` (Standard/High/Max) models,
 *                      routed by Copilot's server-side `POST /auto` router.
 *  - ./src/credits.ts  Credit usage: the `copilot-credits` footer status and
 *                      the `/copilot-credits` command.
 *
 * Optional config: ~/.pi/agent/pi-copilot-qol.json
 *   {
 *     "contextWindow": 200000,
 *     "maxTokens": 64000,
 *     "tier": "balance",
 *     "client": "cli",
 *     "credits": true,
 *     "debug": false
 *   }
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clearAutoState, registerAutoEventHandlers, registerAutoProviders } from "./src/auto.js";
import { registerCreditsCommand, refreshCreditsStatus } from "./src/credits.js";
import { capture, ui } from "./src/ui.js";

export default async function (pi: ExtensionAPI): Promise<void> {
// Powerbar owns its model segment and refreshes it at every agent turn and
// thinking-level change. Observe those updates and restore our route after
// Powerbar processes them, independent of extension load order.
let powerbarRoute: { level: string; modelId: string } | undefined;
const emitPowerbarModel = (route: { level: string; modelId: string }, suffix: string) => {
	pi.events.emit("powerbar:update", { id: "model", text: `${route.level} → ${route.modelId}${suffix}`, color: "dim" });
};
ui.powerbarModelUpdate = pi.events ? (level, modelId) => {
	powerbarRoute = { level, modelId };
	const thinking = pi.getThinkingLevel?.();
	emitPowerbarModel(powerbarRoute, thinking ? ` · ${thinking}` : "");
} : undefined;
pi.events?.on("powerbar:update", (data) => {
	const update = data as { id?: unknown; text?: unknown } | undefined;
	const route = powerbarRoute;
	if (!route || update?.id !== "model" || typeof update.text !== "string") return;
	const text = update.text;
	if (text !== route.level && !text.startsWith(`${route.level} · `)) return;
	// Run after the original emission's listeners, even if ours was loaded first.
	queueMicrotask(() => {
		if (powerbarRoute === route) emitPowerbarModel(route, text.slice(route.level.length));
	});
});
const clearPowerbarRoute = (model?: Model<Api>) => {
	if (!powerbarRoute) return;
	powerbarRoute = undefined;
	// If Powerbar already refreshed before this handler, undo any pending or
	// earlier restoration and leave its normal selected-model display intact.
	const thinking = model?.reasoning ? pi.getThinkingLevel?.() : undefined;
	pi.events?.emit("powerbar:update", {
		id: "model", text: model ? `${model.id}${thinking ? ` · ${thinking}` : ""}` : undefined, color: "dim",
	});
};

	// One capture point for ctx.ui helpers; features surface through them.
	pi.on("session_start", (_e, ctx) => {
		clearPowerbarRoute(ctx.model);
		capture(ctx as never);
		void refreshCreditsStatus(ctx.model);
	});
	pi.on("model_select", async (event, ctx) => {
		clearPowerbarRoute(event.model);
		capture(ctx as never);
		// Copilot models show the credit status; others clear it (powerline hides it).
		void refreshCreditsStatus(event.model);
	});
	pi.on("session_shutdown", async () => { powerbarRoute = undefined; });

	// Auto/Fusion models, then their conversation-scoped handlers.
	await registerAutoProviders(pi);
	registerAutoEventHandlers(pi);

	// A tree navigation changes the conversation an anchor was chosen for.
	pi.on("session_tree", async (_event, ctx) => {
		clearPowerbarRoute(ctx.model);
		clearAutoState(ctx);
	});

	// Credit usage QoL: /copilot-credits (the footer refreshes itself).
	registerCreditsCommand(pi);
}
