import { Component, type ReactNode } from 'react';

/** The message as escaped plain text: the fallback for anything that cannot be rendered. */
export function PlainText({ text }: { text: string }) {
  return <div className="whitespace-pre-wrap break-words">{text}</div>;
}

/** A message that fails to render must not unmount the app (and the board with it). */
export class MessageBoundary extends Component<
  { text: string; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <PlainText text={this.props.text} /> : this.props.children;
  }
}
