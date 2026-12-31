import { expect, test } from "bun:test";
import { watchStream } from "./mic";

test("reports a microphone that goes away, once", () => {
  const track = new EventTarget();
  let lost = 0;
  watchStream({ getAudioTracks: () => [track] } as unknown as MediaStream, () => lost++);
  track.dispatchEvent(new Event("ended"));
  track.dispatchEvent(new Event("ended"));
  expect(lost).toBe(1);
});
