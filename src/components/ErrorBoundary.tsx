// Keeps a display error inside the part of the window it happened in. Without one, React removes the
// whole interface.
import { Component, type ReactNode } from "react";
import { errorDetail } from "../lib/actionErrors";
import { confirmAction } from "../lib/confirm";
import { reportProblem } from "../lib/reportProblem";
import { Button } from "./ui";

interface Props {
  /** What the user calls this part: "Agent Toolbox", "The sidebar". */
  name: string;
  /** A new value (another view or chat) clears the error. */
  resetKey?: string | null;
  /** Parts that float over the window disappear instead of taking space. */
  quiet?: boolean;
  children: ReactNode;
}

export class ErrorBoundary extends Component<Props, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`${this.props.name} could not be shown`, error);
    if (!this.props.quiet) return;
    // Nothing takes its place, so say it, and try again with the next click.
    void import("../stores/app").then(({ useApp }) => useApp.getState().setError(`${this.props.name} could not be shown. Try again, or restart Orbit if it keeps happening.\n${errorDetail(error)}`));
    window.addEventListener("pointerdown", this.retry, { once: true });
  }

  componentWillUnmount() {
    window.removeEventListener("pointerdown", this.retry);
  }

  retry = () => this.setState({ error: null, failed: false });

  reload = async () => {
    const { useCode } = await import("../stores/code");
    if (Object.values(useCode.getState().buffers).some((b) => b.dirty) && !(await confirmAction("Files in the Code view have unsaved changes. Reload and lose them?", "Reload"))) return;
    location.reload();
  };

  componentDidUpdate(before: Props) {
    if (this.state.failed && before.resetKey !== this.props.resetKey) this.setState({ error: null, failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.quiet) return null;
    return (
      <main className="flex min-w-0 flex-1 flex-col items-start justify-center gap-3 overflow-y-auto bg-bg p-6" data-view-error>
        <div role="alert" className="w-full max-w-lg space-y-2">
          <h1 className="text-[15px] font-semibold">{this.props.name} could not be shown</h1>
          <p className="text-[13px] text-dim">Running agents are not affected. Try again, or reload the window if it keeps happening.</p>
          <p className="selectable max-h-[30vh] overflow-auto whitespace-pre-wrap break-words text-[12px] text-mute">{errorDetail(this.state.error)}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="primary" onClick={this.retry}>Try again</Button>
          <Button onClick={() => void this.reload()}>Reload window</Button>
          <Button onClick={() => reportProblem(`${this.props.name} could not be shown.`)}>Report a problem</Button>
        </div>
      </main>
    );
  }
}
