import { expect, test } from "bun:test";
import { libraryItems } from "./library";
import type { Workspace } from "./ipc";

const work = (id: string, status: Workspace["status"], updatedAt = 5) =>
  ({ id, name: "Repair " + id, branch: "you/" + id, agent: "codex", repoId: "r", status, updatedAt } as Workspace);

test("the library shows archived work and successful runs, never duplicate restored rows", () => {
  const ready = work("receipt", "done");
  const draft = work("draft", "idle");
  const rows = libraryItems([ready, draft, work("job","running"), work("test","error")],
    [ready, work("receipt-export","idle",12)], {}, {}, { r: "Relay" }, "");
  expect(libraryItems([ready], [], {}, {}, {}, "", new Set([ready.id]))).toEqual([]);
  expect(rows.map(r => [r.ws.id, r.kind])).toEqual([["receipt-export","Archived"],["receipt","Finished"]]);
});

test("library search matches terms across project, branch, agent and status", () => {
  const rows = libraryItems([work("cart","done")], [work("auth","done")], {}, {}, { r: "Relay" }, " RELAY  You/auth Codex archived");
  expect(rows.map(r => r.ws.id)).toEqual(["auth"]);
});
