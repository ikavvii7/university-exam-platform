import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled UI error:", error.message, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="center-screen">
          <div className="auth-card">
            <div className="brand-label">Unexpected Error</div>
            <h1>Something went wrong</h1>
            <p className="auth-subtitle">
              The interface encountered an unexpected error. Your saved work remains on the server.
            </p>
            <button
              type="button"
              className="btn btn-primary btn-full"
              onClick={() => window.location.reload()}
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
