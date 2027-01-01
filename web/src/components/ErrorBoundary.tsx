import { Component, type ReactNode } from "react";

/** The map is drawn with WebGL, which some browsers or work computers switch off. */
function canDrawMap(): boolean {
  return document.createElement("canvas").getContext("webgl2") !== null;
}

/** Last resort: a render crash shows a reload button instead of a blank page. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="crash" role="alert">
        <p>
          {canDrawMap() ? "Something went wrong."
            : "Your browser can’t draw the map: 3D graphics (WebGL) are switched off. Please try another browser."}
        </p>
        <button type="button" onClick={() => window.location.reload()}>Reload the page</button>
      </div>
    );
  }
}
