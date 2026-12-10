/**
 * @vitest-environment jsdom
 */
/** The waiting placeholder names the step the server reported and stays calm on a long wait. */
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ThinkingIndicator } from './ThinkingIndicator';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('names the current step beside the dots', () => {
  render(<ThinkingIndicator status="Looking through your sources…"/>);
  expect(screen.getByRole('status').textContent).toContain('Looking through your sources');
});

it('falls back to a neutral label before the first server step', () => {
  render(<ThinkingIndicator status=""/>);
  expect(screen.getByRole('status').textContent).toContain('Thinking');
});

it('adds one reassurance after a long wait and resets when the step changes', () => {
  vi.useFakeTimers();
  const view = render(<ThinkingIndicator status="Preparing your reply…"/>);
  expect(screen.queryByText(/Still working/)).toBeNull();
  act(() => { vi.advanceTimersByTime(12_000); });
  expect(screen.getByText(/Still working/)).toBeTruthy();
  view.rerender(<ThinkingIndicator status="Writing your reply…"/>);
  expect(screen.queryByText(/Still working/)).toBeNull();
});
