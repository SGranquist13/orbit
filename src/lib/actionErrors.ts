/** Use the message alone. Stacks, command arguments and arbitrary objects may contain private data. */
export function errorDetail(reason: unknown): string {
  const raw = typeof reason === "string" ? reason : reason && typeof reason === "object" &&
    "message" in reason && typeof reason.message === "string" ? reason.message : "";
  return raw.trim().replace(/^Error:\s*/i, "") || "Orbit didn’t receive an error description.";
}

export function actionFailure(action: string, reason: unknown, recovery: string) {
  return `${action}\n${errorDetail(reason)}\n${recovery}`;
}

/** Already actionable errors need no extra line. Never recommend replaying a partial write blindly. */
export function recoveryHint(message: string) {
  if (/\b(try again|retry|reload|reopen|restart|check that|select another|install|sign in|choose a|from the inbox|open the|copy the|before trying|before retrying|can still|try a)\b/i.test(message)) return "";
  if (/database is locked/i.test(message)) return "Another program is using Orbit’s database. Close it, then try again.";
  if (/clipboard|notallowederror/i.test(message)) return "Check clipboard access and try again.";
  if (/no space|disk full|enospc/i.test(message)) return "Free some disk space, then try again.";
  if (/permission denied|access (?:is )?denied|read.only|eacces/i.test(message)) return "Check the file or folder permissions before trying again.";
  if (/network|timed? out|connection|offline|failed to fetch/i.test(message)) return "Check your connection and refresh the view before retrying.";
  return "Check what changed before trying again. If this continues, copy diagnostics from Settings.";
}
