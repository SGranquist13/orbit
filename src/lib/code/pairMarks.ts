import { RangeSet, StateEffect, StateField } from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import type { PairNote } from "../ipc";

export const setPairMarks = StateEffect.define<PairNote[]>();
class PairMarker extends GutterMarker {
  constructor(readonly notes: PairNote[]) { super(); }
  toDOM() {
    const el = document.createElement("span");
    el.className = this.notes.some(n => n.severity === "warn") ? "text-warn" : "text-info";
    el.textContent = "!";
    el.title = this.notes.map(n => n.text).join("\n");
    el.setAttribute("aria-label", el.title);
    return el;
  }
}
const pairState = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    let marks = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setPairMarks)) {
      const lines = new Map<number, PairNote[]>();
      for (const n of e.value) if (n.line >= 1 && n.line <= tr.state.doc.lines) lines.set(n.line, [...(lines.get(n.line) ?? []), n]);
      marks = RangeSet.of([...lines].sort(([a], [b]) => a - b).map(([line, notes]) => new PairMarker(notes).range(tr.state.doc.line(line).from)));
    }
    return marks;
  },
});
export const pairMarks = [pairState, gutter({ class: "cm-pair-gutter", markers: v => v.state.field(pairState) }), EditorView.baseTheme({ ".cm-pair-gutter .cm-gutterElement": { padding: "0 3px", cursor: "help" } })];
