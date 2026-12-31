/** Puts the width scrollbars take on this PC in `--scrollbar`; it differs per system and is 0 where they float. */
export function installScrollbarWidth() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;width:100px;height:50px;overflow-y:scroll";
  document.body.append(probe);
  document.documentElement.style.setProperty("--scrollbar", `${probe.offsetWidth - probe.clientWidth}px`);
  probe.remove();
}
