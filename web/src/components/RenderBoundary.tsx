import React from 'react';

interface RenderBoundaryProps {
  children: React.ReactNode;
  fallback: React.ReactNode;
}

/** A feature chunk failure must not unmount the surrounding chat and its drafts. */
export class RenderBoundary extends React.Component<RenderBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
