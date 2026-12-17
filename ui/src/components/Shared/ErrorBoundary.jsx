/* FluxDM — Shared/ErrorBoundary.jsx
 * Catches what a component throws while it renders and shows an alert where that component was. React unmounts the
 * whole tree when nothing catches such an error, and the packaged app has no developer tools to say why, so the
 * window would be empty and silent. Each view has one of these around it (App.jsx), and the whole app has one more
 * (Root.jsx) as the last resort.
 *
 * Not caught here, because React does not hand them to a boundary: errors in event handlers, in promises nobody
 * awaits and in timers. */
import React from "react";

const MAX_MESSAGE = 600;
let boundaries = 0;

/* What to show of whatever was thrown. It is not always an Error, and an object can refuse to become text. */
export function messageOf(thrown) {
  let text;
  try {
    text = String(thrown instanceof Error ? thrown.message : thrown).trim();
  } catch {
    return "No message could be read from it.";
  }
  if (text === "") return "No message was given.";
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text;
}

const reloadWindow = () => window.location.reload();

const button = {
  padding: "8px 14px",
  background: "var(--bg-hover)",
  border: "1px solid var(--text-dim)",
  borderRadius: 6,
  color: "var(--text-main)",
  fontSize: 11,
  fontFamily: "inherit",
  cursor: "pointer",
};

/* title: what the alert says, e.g. "Scheduler stopped working".
 * retry: offer Try again, which draws the children once more (default true). Where drawing them again cannot help,
 *   as for the whole app, only Reload window is offered.
 * onReload: what Reload window does (default: reload the page). */
export default class ErrorBoundary extends React.Component {
  state = { error: null };

  titleId = `error-boundary-${++boundaries}`;

  wayOut = React.createRef();

  static getDerivedStateFromError(thrown) {
    return { error: { message: messageOf(thrown) } };
  }

  componentDidMount() {
    this.focusWayOut();
  }

  /* A new error, not just a new drawing of the same alert: after Try again breaks again, React has replaced the
   * alert, buttons included, and the focus has fallen to the page. */
  componentDidUpdate(_props, before) {
    if (this.state.error !== before.error) this.focusWayOut();
  }

  /* Whatever had the focus inside the children is gone, and the focus has fallen to the page. The way out is where
   * it belongs then; if the focus is somewhere else, on the sidebar say, it stays there. */
  focusWayOut() {
    const active = document.activeElement;
    if (this.state.error && this.wayOut.current && (!active || active === document.body)) {
      this.wayOut.current.focus();
    }
  }

  tryAgain = () => this.setState({ error: null });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { title, retry = true, onReload = reloadWindow } = this.props;
    return (
      <div
        role="alert"
        aria-labelledby={this.titleId}
        style={{ margin: 20, padding: 20, background: "var(--bg-panel)", border: "1px solid var(--red)", borderRadius: 8 }}
      >
        <h2 id={this.titleId} style={{ fontSize: 13, letterSpacing: 1, color: "var(--red)", marginBottom: 10 }}>
          {title}
        </h2>
        <p style={{ fontSize: 12, lineHeight: 1.5, marginBottom: 10 }}>
          Something went wrong while this was being drawn. Your downloads are not affected: the daemon keeps running
          them.
        </p>
        <p style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 4 }}>The error was:</p>
        <pre
          style={{
            userSelect: "text",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            maxHeight: 200,
            overflow: "auto",
            marginBottom: 16,
            padding: 10,
            fontSize: 11,
            fontFamily: "inherit",
            color: "var(--text-main)",
            background: "var(--bg-base)",
            border: "1px solid var(--border)",
            borderRadius: 6,
          }}
        >
          {error.message}
        </pre>
        <div style={{ display: "flex", gap: 10 }}>
          {retry && (
            <button type="button" ref={this.wayOut} onClick={this.tryAgain} style={button}>
              Try again
            </button>
          )}
          <button type="button" ref={retry ? undefined : this.wayOut} onClick={onReload} style={button}>
            Reload window
          </button>
        </div>
      </div>
    );
  }
}
