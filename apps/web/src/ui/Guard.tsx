import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Icon } from './Icon';

/** Keeps a failure inside one part of the window: the rest (above all the running agents) stays usable. */
export class Guard extends Component<{ what: string; children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`${this.props.what} failed:`, error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="empty" role="alert">
        <h2 className="row"><Icon name="alert" className="warn-text" /> {this.props.what} stopped working</h2>
        <p>The rest of CIC still works, and agents keep running. This is a bug in CIC.</p>
        <pre className="check-output" style={{ maxWidth: '100%' }}>{error.message}</pre>
        <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
      </div>
    );
  }
}
