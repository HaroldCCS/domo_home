import { Component, type ReactNode } from 'react';

/** Si una parte falla (p. ej. el 3D sin WebGL), muestra un aviso en vez de dejar la app en blanco. */
export class ErrorBoundary extends Component<{ fallback: (err: Error) => ReactNode; children: ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) {
    return { err };
  }
  render() {
    return this.state.err ? this.props.fallback(this.state.err) : this.props.children;
  }
}
