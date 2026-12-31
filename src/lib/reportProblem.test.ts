import { describe, expect, test } from "bun:test";
import { issueUrl, reportProblem, useReportProblem } from "./reportProblem";

describe("report a problem", () => {
  test("the issue address carries only a title and a note", () => {
    reportProblem("something private happened");
    const url = new URL(issueUrl("https://github.com/SGranquist13/orbit", "1.2.3"));
    expect(url.origin + url.pathname).toBe("https://github.com/SGranquist13/orbit/issues/new");
    expect([...url.searchParams.keys()]).toEqual(["title", "body"]);
    expect(url.searchParams.get("title")).toBe("Problem report (Orbit 1.2.3)");
    expect(url.href).not.toContain("private");
  });

  test("a later opening does not replace what was typed", () => {
    useReportProblem.setState({ happened: "" });
    reportProblem("Settings could not be shown.");
    reportProblem("Something else.");
    expect(useReportProblem.getState().happened).toBe("Settings could not be shown.");
  });
});
