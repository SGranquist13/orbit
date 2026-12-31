import { expect, test } from "bun:test";
import { useToolbox } from "./toolbox";

test("why a plan did not start stays until another project or toolbox is chosen", async () => {
  useToolbox.setState((s) => ({ form: { ...s.form, repoId: "a", toolboxId: "" } }));
  useToolbox.setState({ planError: "Not trusted." });
  // Leaving the form and coming back, as the sidebar and "New run" do.
  await useToolbox.getState().openStart();
  useToolbox.setState((s) => ({ form: { ...s.form, task: "still typing" } }));
  expect(useToolbox.getState().planError).toBe("Not trusted.");
  useToolbox.setState((s) => ({ form: { ...s.form, repoId: "b" } }));
  expect(useToolbox.getState().planError).toBe("");
});
