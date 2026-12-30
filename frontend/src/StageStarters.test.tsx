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

it('shows the CDE2300 HMW format above editable secondary tools', () => {
  const onChoose = vi.fn();
  render(<StageStarters stageId="problem_identification" disabled={false} collapsed={false} setCollapsed={() => {}} onChoose={onChoose} />);
  expect(screen.queryByRole('button', { name: 'Job statement' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
  expect(screen.getByRole('button', { name: 'Job statement' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Empathy map' })).toBeTruthy();
  expect(screen.getByText('How might we … for … so that …?')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Draft my HMW' }));
  expect(onChoose).toHaveBeenCalledWith(expect.stringContaining('for … (user)'));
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

it('disables scaffold insertion while blocked', () => {
  const onChoose = vi.fn();
  render(<StageStarters stageId="problem_identification" disabled collapsed={false} setCollapsed={() => {}} onChoose={onChoose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Draft my HMW' }));
  expect(onChoose).not.toHaveBeenCalled();
});

it('keeps the concept cue and remaining tools without a primary action', () => {
  const onChoose = vi.fn();
  render(<StageStarters stageId="concept_generation" disabled={false} collapsed={false} setCollapsed={() => {}} onChoose={onChoose} />);
  expect(screen.getByText('Explore different ways to answer your How Might We.')).toBeTruthy();
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['More tools']);
  expect(screen.queryByText(/creative matrix/i)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More tools' }));
  for (const label of ['Crazy 8', 'Powers of Ten', 'Combine old elements', 'Metaphor or analogy']) {
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Crazy 8' }));
  expect(onChoose).toHaveBeenCalledWith(expect.stringContaining('eight different ideas'));
  expect(screen.queryByText(/creative matrix/i)).toBeNull();
});
