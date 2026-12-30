/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CriticalThinkingSkills, criticalThinkingDimensions } from './CriticalThinkingSkills';
afterEach(cleanup);
it('shows all six unassessed rows immediately with optional definitions and no fake zeros', () => {
  render(<CriticalThinkingSkills scores={[]}/>);
  expect([...document.querySelectorAll('.skill-head strong')].map(row => row.textContent)).toEqual([...criticalThinkingDimensions]);
  expect(screen.getAllByText('Not yet assessed')).toHaveLength(6);
  expect(document.querySelectorAll('.skill-pips span')).toHaveLength(24);
  expect(document.querySelectorAll('.skill-pips span[data-on]')).toHaveLength(0);
  expect(document.querySelector('details')).toBeNull();
  expect(document.body.textContent).not.toContain('0/4');
  fireEvent.click(screen.getByRole('button', { name: 'Show tips' }));
  expect(document.querySelectorAll('.skill-note')).toHaveLength(6);
});
it('shows saved scores and levels in partial assessments without highlights', () => {
  render(<CriticalThinkingSkills scores={[{ dimension: 'Analysis', score: 2 }, { dimension: 'Evaluation', score: 4 }, { dimension: 'Inference', score: null }]}/>);
  expect(document.querySelectorAll('.skill-row')).toHaveLength(6);
  expect(screen.getByText('2/4')).toBeTruthy();
  expect(screen.getByText('4/4')).toBeTruthy();
  expect(screen.getAllByText('Not yet assessed')).toHaveLength(4);
  expect(document.querySelectorAll('.skill-pips span[data-on]')).toHaveLength(6);
  expect(document.querySelector('.skill-note')).toBeNull();
  expect(document.body.textContent).not.toMatch(/Strongest|Grow next|Keep building/);
  fireEvent.click(screen.getByRole('button', { name: 'Show tips' }));
  expect(document.querySelectorAll('.skill-note')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'Hide tips' }));
  expect(document.querySelector('.skill-note')).toBeNull();
});
