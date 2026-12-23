/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StageStarters } from './StageStarters';

afterEach(() => {
  cleanup();
  document.head.querySelectorAll('meta[name="course-code"]').forEach(node => node.remove());
});

function setCourseCode(code: string) {
  const meta = document.createElement('meta');
  meta.name = 'course-code';
  meta.content = code;
  document.head.append(meta);
}

it('keeps CDE2300 lecture chips for the legacy module', () => {
  const onChoose = vi.fn();
  render(<StageStarters stageId="problem_identification" disabled={false} collapsed={false} setCollapsed={() => {}} onChoose={onChoose} />);
  expect(screen.getByRole('button', { name: 'Job statement' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Empathy map' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'How Might We' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Share my idea' })).toBeNull();
});

it('offers neutral general starters for a non-CDE2300 module', () => {
  setCourseCode('CDE5311');
  const onChoose = vi.fn();
  render(<StageStarters stageId="problem_identification" disabled={false} collapsed={false} setCollapsed={() => {}} onChoose={onChoose} />);
  expect(screen.getByRole('button', { name: 'Share my idea' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Test an assumption' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'What next?' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Job statement' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Share my idea' }));
  expect(onChoose).toHaveBeenCalledWith('My idea so far is…\nWhat I am not sure about: ');
});
