import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ConsoleRecoveryScreen } from './ConsoleRecoveryScreen';

export type ConsoleRenderErrorBoundaryProps = {
  children: ReactNode;
  onOpenV1: () => void;
  onReload: () => void;
};

type ConsoleRenderErrorBoundaryState = {
  failed: boolean;
};

export class ConsoleRenderErrorBoundary extends Component<
  ConsoleRenderErrorBoundaryProps,
  ConsoleRenderErrorBoundaryState
> {
  state: ConsoleRenderErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ConsoleRenderErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <ConsoleRecoveryScreen
          onOpenV1={this.props.onOpenV1}
          onReload={this.props.onReload}
        />
      );
    }
    return this.props.children;
  }
}
