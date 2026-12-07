/**
 * UI helper references captured from extension contexts. streamSimple has
 * no ctx, so the entry captures ctx.ui helpers once per session and the
 * feature modules surface routes and status through these refs.
 */

/** Show a notification (toast / inline). */
type NotifyFn = (message: string, variant: "info" | "success" | "warning" | "error") => void;
/** Set or clear a named footer/status text (undefined clears; powerline items hide when missing). */
type StatusFn = (key: string, text: string | undefined) => void;
/** Update the Powerbar `model` segment with the routed model. */
type PowerbarModelUpdateFn = (level: string, modelId: string) => void;

export const ui: {
	notify?: NotifyFn;
	status?: StatusFn;
	powerbarModelUpdate?: PowerbarModelUpdateFn;
} = {};

/** Capture ctx.ui helpers for streamSimple, which receives no context. */
export function capture(ctx: { ui?: { notify?: unknown; setStatus?: unknown } }): void {
	const uiCtx = ctx?.ui as { notify?: NotifyFn; setStatus?: StatusFn } | undefined;
	if (uiCtx?.notify) ui.notify = (m, v) => uiCtx.notify?.(m, v);
	if (uiCtx?.setStatus) ui.status = (k, t) => uiCtx.setStatus?.(k, t);
}
