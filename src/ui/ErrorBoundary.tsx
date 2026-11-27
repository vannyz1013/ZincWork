import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Keeps one broken page (e.g. an unexpected record shape) from blanking the
 * whole app. Navigation stays usable and the user is pointed at backup.
 * Reset by changing `resetKey` (the route path).
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ZincWork] page crashed', error, info.componentStack);
  }

  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page">
        <div className="card" style={{ padding: 24, maxWidth: 640 }}>
          <h1>This page hit an error</h1>
          <p className="muted" style={{ marginTop: 8 }}>
            Your data is still stored locally. Other pages keep working. If this keeps happening, download a backup from Settings first.
          </p>
          <pre className="mono small" style={{ whiteSpace: 'pre-wrap', color: 'var(--fail)', marginTop: 12 }}>
            {this.state.error.message}
          </pre>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            <a className="btn ghost" href="#/settings">
              Settings & backup
            </a>
          </div>
        </div>
      </div>
    );
  }
}
