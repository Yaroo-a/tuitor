import { describe, expect, it } from 'vitest';
import { ShapeBackground } from './shape-background';

describe('ShapeBackground (BOARD-18)', () => {
  /** Applies what `update` asks for, like `Board` does, until nothing is left to do. */
  function board() {
    const background = new ShapeBackground();
    const state = { activeTool: { type: 'freedraw' }, currentItemBackgroundColor: 'transparent' };
    const settle = () => {
      for (let i = 0; i < 3; i++) {
        const next = background.update(state);
        if (next === null) return state.currentItemBackgroundColor;
        state.currentItemBackgroundColor = next;
      }
      throw new Error('never settles');
    };
    return {
      tool: (type: string) => ((state.activeTool = { type }), settle()),
      choose: (color: string) => ((state.currentItemBackgroundColor = color), settle()),
    };
  }

  it('the pen has no background, the shapes keep the chosen one', () => {
    const b = board();
    expect(b.tool('rectangle')).toBe('transparent');
    expect(b.choose('#a5d8ff')).toBe('#a5d8ff');
    expect(b.tool('freedraw')).toBe('transparent');
    expect(b.tool('eraser')).toBe('#a5d8ff');
    expect(b.tool('freedraw')).toBe('transparent');
    expect(b.tool('ellipse')).toBe('#a5d8ff');
  });

  it('a background taken off stays off', () => {
    const b = board();
    b.tool('rectangle');
    b.choose('#a5d8ff');
    b.tool('freedraw');
    b.tool('rectangle');
    expect(b.choose('transparent')).toBe('transparent');
    expect(b.tool('freedraw')).toBe('transparent');
    expect(b.tool('rectangle')).toBe('transparent');
  });

  it('one chosen by a shortcut while the pen is on goes to the shapes', () => {
    const b = board();
    expect(b.choose('#ffc9c9')).toBe('transparent');
    expect(b.tool('diamond')).toBe('#ffc9c9');
  });
});
