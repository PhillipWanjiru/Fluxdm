/* FluxDM — src/Root.jsx
 * What index.js draws: the app in its store, inside the last resort. A view that breaks is caught by the boundary
 * around it (App.jsx); this one catches the rest, the sidebar and the app's own hooks, and offers the reload only,
 * because drawing the same app again from the same state would break the same way. */
import React from "react";
import { Provider } from "react-redux";
import App from "./App";
import ErrorBoundary from "./components/Shared/ErrorBoundary";

export default function Root({ store }) {
  return (
    <ErrorBoundary title="FluxDM stopped working" retry={false}>
      <Provider store={store}>
        <App />
      </Provider>
    </ErrorBoundary>
  );
}
