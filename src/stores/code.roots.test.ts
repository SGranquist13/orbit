import { expect, test } from "bun:test";
import { codeApi, codeEvents, events } from "../lib/ipc";
import { useApp } from "./app";
import { useCode } from "./code";

test("a saved folder that went with an archived workspace is closed without an error", async () => {
  const watch = codeApi.watch;
  const { onAgentEvent } = events, { onFs } = codeEvents;
  events.onAgentEvent = codeEvents.onFs = async () => () => {};
  codeApi.watch = async () => { throw "Cannot open /w/gone: No such file or directory (os error 2)"; };
  useApp.setState({ workspaces: [], error: null });
  useCode.setState({ roots: [{ path: "/w/gone", label: "gone", workspaceId: "archived", mode: "manual", tabs: [], activeRel: null, expanded: [""] }], activeRoot: "/w/gone" });
  try {
    await useCode.getState().init();
    expect([useCode.getState().roots, useCode.getState().activeRoot]).toEqual([[], null]);
    // (Bun has no localStorage, so the layout warning may appear.)
    expect(useApp.getState().error ?? "").not.toContain("/w/gone");
  } finally {
    codeApi.watch = watch;
    events.onAgentEvent = onAgentEvent;
    codeEvents.onFs = onFs;
  }
});
