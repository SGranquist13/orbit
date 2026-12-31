import { expect, test } from "bun:test";
import { nextPlace, visit, type Trail } from "./history";

const p = (key: string) => ({ key });
const go = (...keys: string[]) => keys.reduce((t, k) => visit(t, p(k)), { places: [], at: -1 } as Trail<{ key: string }>);
const all = () => true;

test("back and forward walk the pages in order, and a new page drops what was ahead", () => {
  const trail = go("inbox", "chat:a", "chat:a", "control");
  expect(trail.places.map(x => x.key)).toEqual(["inbox", "chat:a", "control"]);
  expect(nextPlace(trail, -1, all)).toBe(1);
  expect(nextPlace(trail, 1, all)).toBe(-1);
  const back = { ...trail, at: 1 };
  expect(nextPlace(back, 1, all)).toBe(2);
  expect(visit(back, p("board")).places.map(x => x.key)).toEqual(["inbox", "chat:a", "board"]);
});

test("a chat that is gone is stepped over, and never lands on the page already open", () => {
  const trail = go("inbox", "chat:gone", "inbox");
  expect(nextPlace(trail, -1, x => x.key !== "chat:gone")).toBe(-1);
  expect(nextPlace(go("control", "chat:gone", "inbox"), -1, x => x.key !== "chat:gone")).toBe(0);
});

test("the empty first page is replaced, and the list stays bounded", () => {
  expect(visit(go("start"), p("chat:a"), true)).toEqual({ places: [p("chat:a")], at: 0 });
  const long = go(...Array.from({ length: 250 }, (_, i) => "p" + i));
  expect(long.places.length).toBe(100);
  expect(long.places[long.at].key).toBe("p249");
});
