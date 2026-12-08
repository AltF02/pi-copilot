/**
 * Shared foundation for the Copilot QoL extension modules: configuration,
 * the debug logger, the client identity profiles, Copilot token resolution,
 * and the CAPI header set every feature reuses.
 */

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const PROVIDER_ID = "github-copilot-auto";
export const MODEL_ID = "auto";
export const FUSION_PROVIDER_ID = "github-copilot-fusion";
export const FUSION_MODEL_ID = "standard";
export const SOURCE_PROVIDER = "github-copilot";

export const COPILOT_API_VERSION = "2026-08-01";
export const COPILOT_META_API_VERSION = "2026-09-21";
export const AUTO_TIMEOUT_MS = 5000;
export const SESSION_REFRESH_SKEW_MS = 60_000;
export const TOKEN_REFRESH_SKEW_MS = 5 * 60_000;

// Routing profiles accepted by `POST /auto` (VS Code's current
// `autoModeTiers`). The old names still route server-side, but current VS Code
// normalizes them before sending. Use current names on the wire.
export const AUTO_MODE_TIERS = ["efficiency", "balance", "intelligence", "fast"] as const;
export type AutoModeTier = (typeof AUTO_MODE_TIERS)[number];
export const LEGACY_TIER_ALIASES: Readonly<Record<string, AutoModeTier>> = {
	eco: "efficiency",
	balanced: "balance",
	max: "intelligence",
};
// Tiers offered as pickable `auto-*` models. `fast` is VS Code's internal
// inline-chat default and is intentionally not offered as a picker choice.
export const SELECTABLE_TIERS: readonly AutoModeTier[] = ["efficiency", "balance", "intelligence"];
export const DEFAULT_TIER: AutoModeTier = "balance";

export function normalizeTier(value: unknown): AutoModeTier | undefined {
	if (typeof value !== "string") return undefined;
	const tier = LEGACY_TIER_ALIASES[value] ?? value;
	return (AUTO_MODE_TIERS as readonly string[]).includes(tier) ? tier as AutoModeTier : undefined;
}

// Client identity presented to the Copilot API.
//
// "cli" (default) — the native GitHub Copilot CLI: `copilot/<ver>` user agent
// and `copilot-developer-cli` integration id, as captured from the CLI's own
// requests (it is built on the OpenAI Stainless-generated JS SDK, so the
// x-stainless-* fingerprint family rides along from the OpenAI client below).
// Verified end-to-end against POST /auto, GET /meta, POST /model/fusion and the
// /responses chat endpoint with a business-seat token: router decisions, Fusion
// tier discovery, plan minting and session-token billing all answer exactly as
// they do for VS Code. Token exchange against api.github.com instead uses the
// CLI's GitHub-app identity (`GitHubCopilotCLI/<ver>` + `copilot-cli`).
// "vscode" — the previous VS Code Copilot Chat profile (`vscode-chat`), which
// pi's built-in provider also uses.
const COPILOT_CLI_VERSION = "1.0.109";
const COPILOT_VSCODE_VERSION = "0.67.0";

/** Per-profile identity headers, keyed by Copilot API surface. */
export type ClientProfile = {
	/** Headers on api.*.githubcopilot.com calls (router, chat, meta). */
	api: Record<string, string>;
	/** Headers on api.github.com copilot_internal calls (token exchange). */
	github: Record<string, string>;
	/** Correlation ids constant for the process, re-sent on every call. */
	session: Record<string, string>;
	/** Chat-request extras added by delegateStream. */
	chat: Record<string, string>;
	/** Mint an X-Interaction-Id per chat request (the CLI correlates turns). */
	chatInteractionId: boolean;
};

const VSCODE_API_HEADERS = {
	"User-Agent": `GitHubCopilotChat/${COPILOT_VSCODE_VERSION}`,
	"Editor-Version": "vscode/1.139.0",
	"Editor-Plugin-Version": `copilot-chat/${COPILOT_VSCODE_VERSION}`,
	"Copilot-Integration-Id": "vscode-chat",
};

const VSCODE_SESSION_ID = `${randomUUID()}${Date.now()}`;
const VSCODE_MACHINE_ID = randomUUID().replace(/-/g, "");
const VSCODE_DEVICE_ID = randomUUID();
const CLI_SESSION_ID = randomUUID();

export const CLIENT_PROFILES: Record<"cli" | "vscode", ClientProfile> = {
	// Captured native Copilot CLI request on the inference API:
	//   user-agent: copilot/1.0.25 (client/sdk win32 v22.19.0) term/unknown
	//   copilot-integration-id: copilot-developer-cli
	cli: {
		api: {
			"User-Agent": `copilot/${COPILOT_CLI_VERSION} (client/sdk ${process.platform} ${process.version}) term/unknown`,
			"Copilot-Integration-Id": "copilot-developer-cli",
			"Sec-Fetch-Mode": "cors",
		},
		github: {
			"User-Agent": `GitHubCopilotCLI/${COPILOT_CLI_VERSION}`,
			"Copilot-Integration-Id": "copilot-cli",
		},
		session: { "X-Client-Session-Id": CLI_SESSION_ID },
		chat: { "OpenAI-Intent": "conversation-agent", "X-Interaction-Type": "conversation-user" },
		chatInteractionId: true,
	},
	vscode: {
		api: VSCODE_API_HEADERS,
		github: VSCODE_API_HEADERS,
		session: {
			"VScode-SessionId": VSCODE_SESSION_ID,
			"VScode-MachineId": VSCODE_MACHINE_ID,
			"Editor-Device-Id": VSCODE_DEVICE_ID,
		},
		chat: { "OpenAI-Intent": "conversation-edits", "X-Interaction-Type": "conversation" },
		chatInteractionId: false,
	},
};

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export type Config = {
	contextWindow?: number;
	maxTokens?: number;
	/** Default routing tier for the bare `auto` model. Defaults to `balance`. */
	tier?: AutoModeTier;
	/** Client identity on Copilot API calls: the native Copilot CLI (default) or VS Code Copilot Chat. */
	client?: "cli" | "vscode";
	/** Show remaining premium-interaction credits in the footer (default true). /copilot-credits always works. */
	credits?: boolean;
	debug?: boolean;
	/**
	 * Opt in to the Fusion High/Max review in RPC hosts (e.g. T3 Code), where Escape cannot cancel it.
	 * Decides the repair step: "ask" (dialog), "always" or "never". Unset: the review is skipped in RPC.
	 */
	rpcFix?: "ask" | "always" | "never";
};

export function loadConfig(): Config {
	const file = path.join(homedir(), ".pi", "agent", "pi-copilot.json");
	try {
		return JSON.parse(readFileSync(file, "utf8")) as Config;
	} catch {
		return {};
	}
}

export const config = loadConfig();
export const defaultTier: AutoModeTier = normalizeTier(config.tier) ?? DEFAULT_TIER;
export const clientProfile: ClientProfile = CLIENT_PROFILES[config.client === "vscode" ? "vscode" : "cli"];

// ---------------------------------------------------------------------------
// File logger (keeps the TUI clean). Tail:
//   ~/.local/state/pi-copilot/plugin.log
// ---------------------------------------------------------------------------

function logFile(): string {
	if (process.platform === "win32") {
		return path.join(
			process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local"),
			"pi-copilot",
			"plugin.log",
		);
	}
	const xdg = process.env.XDG_STATE_HOME;
	return path.join(xdg ?? path.join(homedir(), ".local", "state"), "pi-copilot", "plugin.log");
}

let logReady: Promise<void> | undefined;
export function log(msg: string): void {
	if (!config.debug) return;
	const file = logFile();
	if (!logReady) {
		logReady = mkdir(path.dirname(file), { recursive: true })
			.then(() => undefined)
			.catch(() => undefined);
	}
	void logReady.then(() => appendFile(file, `${new Date().toISOString()} ${msg}\n`).catch(() => undefined));
}

// ---------------------------------------------------------------------------
// Auth: reuse pi's existing github-copilot OAuth credentials from auth.json
// ---------------------------------------------------------------------------

export type CopilotCreds = {
	type?: string;
	refresh?: string; // GitHub OAuth token (gho_...)
	access?: string; // short-lived Copilot API token
	expires?: number; // ms epoch
	enterpriseUrl?: string;
	/** Model ids this account can route to (kept fresh by pi); bounds the Auto pool. */
	availableModelIds?: string[];
};

export type ResolvedToken = { token: string; baseUrl: string; expires: number };

let cachedToken: ResolvedToken | undefined;
let tokenInflight: Promise<ResolvedToken | undefined> | undefined;

function authFilePath(): string {
	return path.join(homedir(), ".pi", "agent", "auth.json");
}

export function baseUrlFromToken(token: string, enterpriseDomain?: string): string {
	const match = token.match(/proxy-ep=([^;]+)/);
	if (match) return `https://${match[1].replace(/^proxy\./, "api.")}`;
	if (enterpriseDomain) return `https://copilot-api.${enterpriseDomain}`;
	return "https://api.individual.githubcopilot.com";
}

export async function readCreds(): Promise<CopilotCreds | undefined> {
	try {
		const raw = await readFile(authFilePath(), "utf8");
		const auth = JSON.parse(raw) as Record<string, CopilotCreds>;
		return auth[SOURCE_PROVIDER];
	} catch {
		return undefined;
	}
}

export async function exchangeCopilotToken(refresh: string, enterpriseDomain?: string): Promise<ResolvedToken | undefined> {
	const domain = enterpriseDomain || "github.com";
	const url = `https://api.${domain}/copilot_internal/v2/token`;
	const res = await fetch(url, {
		headers: { Accept: "application/json", Authorization: `Bearer ${refresh}`, ...clientProfile.github },
		signal: AbortSignal.timeout(AUTO_TIMEOUT_MS),
	}).catch((e) => {
		log(`token exchange failed: ${String(e)}`);
		return undefined;
	});
	if (!res || !res.ok) {
		log(`token exchange non-ok: ${res?.status}`);
		return undefined;
	}
	const data = (await res.json().catch(() => undefined)) as { token?: string; expires_at?: number } | undefined;
	if (!data || typeof data.token !== "string") return undefined;
	const expires = (data.expires_at ?? Math.floor(Date.now() / 1000) + 25 * 60) * 1000 - TOKEN_REFRESH_SKEW_MS;
	return { token: data.token, baseUrl: baseUrlFromToken(data.token, enterpriseDomain), expires };
}

export async function ensureToken(): Promise<ResolvedToken | undefined> {
	if (cachedToken && Date.now() < cachedToken.expires) return cachedToken;
	if (tokenInflight) return tokenInflight;

	tokenInflight = (async () => {
		const creds = await readCreds();
		if (!creds) {
			log("no github-copilot credentials in auth.json (run /login)");
			return undefined;
		}
		const enterprise = creds.enterpriseUrl;
		// Use the still-valid cached Copilot access token if present.
		if (creds.access && creds.expires && Date.now() < creds.expires - TOKEN_REFRESH_SKEW_MS) {
			cachedToken = {
				token: creds.access,
				baseUrl: baseUrlFromToken(creds.access, enterprise),
				expires: creds.expires - TOKEN_REFRESH_SKEW_MS,
			};
			return cachedToken;
		}
		// Otherwise mint a fresh one from the GitHub OAuth token.
		if (!creds.refresh) return undefined;
		const fresh = await exchangeCopilotToken(creds.refresh, enterprise);
		if (fresh) cachedToken = fresh;
		return cachedToken;
	})().finally(() => {
		tokenInflight = undefined;
	});

	return tokenInflight;
}


// ---------------------------------------------------------------------------
// CAPI headers
// ---------------------------------------------------------------------------

export function capiHeaders(token: string, sessionToken?: string): Record<string, string> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${token}`,
		"Content-Type": "application/json",
		"X-GitHub-Api-Version": COPILOT_API_VERSION,
		...clientProfile.api,
		...clientProfile.session,
	};
	if (sessionToken) headers["Copilot-Session-Token"] = sessionToken;
	return headers;
}
