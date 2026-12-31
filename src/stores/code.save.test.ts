import { expect, test } from "bun:test";
import { codeApi } from "../lib/ipc";
import { useApp } from "./app";
import { useCode } from "./code";

test("a refused save keeps the text and says which file was not written", async () => {
  const write = codeApi.writeFile;
  let refuse = true;
  codeApi.writeFile = async () => {
    if (refuse) throw "Access is denied. (os error 5)";
    return 2;
  };
  const buffer = { text: "typed", savedText: "", mtime: 1, dirty: true, diskChanged: false, loading: false, binary: false, tooLarge: false, error: null };
  useCode.setState({ buffers: { "/r|a.txt": buffer as never }, previews: {} });
  try {
    await useCode.getState().save("a.txt", "/r");
    const kept = useCode.getState().buffers["/r|a.txt"];
    expect([kept.text, kept.dirty]).toEqual(["typed", true]);
    expect(useApp.getState().error).toContain("Couldn’t save a.txt.");
    expect(useApp.getState().error).toContain("still in the editor");
    refuse = false;
    await useCode.getState().save("a.txt", "/r");
    expect(useApp.getState().error).toBeNull();
  } finally {
    codeApi.writeFile = write;
  }
});
