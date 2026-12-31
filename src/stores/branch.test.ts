import { expect, test } from "bun:test";
import { api } from "../lib/ipc";
import { useApp } from "./app";

test("a second click while a branch is being made does not make another", async () => {
  const real = api.branchFromTurn;
  let calls = 0;
  let fail = () => {};
  api.branchFromTurn = () => { calls += 1; return new Promise((_, reject) => { fail = () => reject("stopped"); }); };
  try {
    const first = useApp.getState().branchFromTurn("w-branch", 3);
    await useApp.getState().branchFromTurn("w-branch", 3);
    expect(calls).toBe(1);
    fail();
    await first;
  } finally {
    api.branchFromTurn = real;
  }
});
