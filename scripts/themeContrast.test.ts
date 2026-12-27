import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

function luminance(hex: string) {
  const channels = hex.match(/../g)!.map(c => parseInt(c, 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
for (const theme of ["dark", "light"]) test(theme + " semantic text meets 4.5:1", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const block = css.split('[data-theme="' + theme + '"] {')[1].split("}")[0];
  const tokens = Object.fromEntries([...block.matchAll(/--([a-z-]+): #([a-f0-9]{6});/g)].map(([,name,hex]) => [name,luminance(hex)]));
  function verify(a: string,b: string) {
    const l = tokens[a], r = tokens[b];
    expect((Math.max(l,r)+.05)/(Math.min(l,r)+.05), a+" on "+b).toBeGreaterThanOrEqual(4.5);
  }
  for (const bg of ["bg","panel","raised","hover"]) {
    for (const text of ["fg","dim","mute","run","ok","warn","bad","info","merged"]) verify(text,bg);
  }
  verify("accent-fg","accent");
});
