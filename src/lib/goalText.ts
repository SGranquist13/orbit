/** "2 hours", "90 minutes": whole hours are said as hours. */
export function formatMinutes(minutes: number) {
  if (minutes >= 60 && minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** A goal's stopping rule as one sentence; `check` is the command to set in bold. */
export function goalSentence(checks: string[], turns: number, minutes: number | null) {
  const limit = `for up to ${turns} ${turns === 1 ? "turn" : "turns"}${minutes ? ` or ${formatMinutes(minutes)}` : ""}`;
  if (!checks.length) return { before: "Keeps going until the goal is met", check: "", after: `, ${limit}` };
  const rest = checks.length - 1;
  return { before: "Keeps going until ", check: checks[0], after: `${rest ? ` and ${rest} more ${rest === 1 ? "check" : "checks"} pass` : " passes"}, ${limit}` };
}
