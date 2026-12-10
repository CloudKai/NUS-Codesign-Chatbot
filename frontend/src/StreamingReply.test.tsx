/**
 * @vitest-environment jsdom
 */
/** A reply that is still arriving reads as the coach writing, and stays honest that it is unsaved. */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StreamingReply } from './StreamingReply';

afterEach(cleanup);

it('heads the arriving reply as the coach with a quiet writing marker', () => {
  render(<StreamingReply text="Who crosses here most often?"/>);
  const heading = screen.getByRole('heading', { level: 3 });
  expect(heading.textContent).toContain('Coach');
  expect(heading.textContent).toContain('writing');
  expect(heading.textContent).not.toContain('unsaved preview');
  expect(screen.getByText('Who crosses here most often?')).toBeTruthy();
});

it('tells screen readers the reply is not saved yet', () => {
  render(<StreamingReply text="Draft"/>);
  expect(screen.getByRole('heading', { name: 'Coach writing, not saved yet' })).toBeTruthy();
});

it('says the coach is finishing once the text stops arriving, and back to writing when it resumes', async () => {
  const { vi } = await import('vitest');
  const { act } = await import('@testing-library/react');
  vi.useFakeTimers();
  try {
    const view = render(<StreamingReply text="Who crosses"/>);
    expect(screen.getByRole('heading', { level: 3 }).textContent).toContain('writing');
    act(() => { vi.advanceTimersByTime(1300); });
    expect(screen.getByRole('heading', { level: 3 }).textContent).toContain('finishing');
    expect(screen.getByRole('heading', { name: 'Coach finishing, not saved yet' })).toBeTruthy();
    view.rerender(<StreamingReply text="Who crosses here most often?"/>);
    expect(screen.getByRole('heading', { level: 3 }).textContent).toContain('writing');
  } finally { vi.useRealTimers(); }
});
