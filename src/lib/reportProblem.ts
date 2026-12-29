// What "Report a problem" holds between openings, so closing the dialog does not lose what was typed.
import { create } from "zustand";

export const useReportProblem = create<{ open: boolean; happened: string; expected: string }>(() => ({ open: false, happened: "", expected: "" }));

/** `happened` starts the first box off when it is still empty. */
export function reportProblem(happened = "") {
  useReportProblem.setState((s) => ({ open: true, happened: s.happened || happened }));
}

/** The new-issue page with a title and a note only. The report never goes in the address: addresses end up in logs. */
export function issueUrl(repo: string, version: string): string {
  const query = new URLSearchParams({
    title: `Problem report (Orbit ${version})`,
    body: "Paste your report here. In Orbit, use Report a problem > Copy report.\n",
  });
  return `${repo}/issues/new?${query}`;
}
