import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { useApp } from "../stores/app";
import { actionFailure } from "./actionErrors";

export async function showInFolder(path: string) {
  try {
    await revealItemInDir(path);
  } catch (e) {
    useApp.getState().setError(actionFailure("Couldn’t open File Explorer.", e, "Open the folder manually.\n" + path));
  }
}

/** The address to hand to the browser, or null unless it is http or https. */
export function webUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The only way the app opens a link: agent output, PR text and terminals supply some of them. */
export async function openLink(url: string) {
  try {
    const checked = webUrl(url);
    if (!checked) throw new Error("Only http and https links are opened.");
    await openUrl(checked);
  } catch (e) {
    useApp.getState().setError(actionFailure("Couldn’t open the link.", e, "Copy the address into your browser.\n" + url));
  }
}
