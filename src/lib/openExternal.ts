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

export async function openLink(url: string) {
  try {
    await openUrl(url);
  } catch (e) {
    useApp.getState().setError(actionFailure("Couldn’t open the link.", e, "Copy the address into your browser.\n" + url));
  }
}
