/**
 * Prompt-intent decoding on the existing contributors payload.
 *
 * The block is additive: an absent or malformed one makes the prompt chart
 * unavailable for this read only. It must never surface as a zero series, and
 * the four-week saved-turn table must keep rendering.
 */
import { describe, expect, it } from 'vitest';
import { adaptContributorActivity } from './adapters';
import { LIVE_CONTRIBUTORS } from '../test/payloads';

const INTENTS = ['lecture_help', 'improve_design', 'project_coaching', 'unknown'];

/** The live-shaped contributors payload plus the additive prompt-intent block. */
export const CONTRIBUTORS_WITH_INTENTS = {
  ...LIVE_CONTRIBUTORS,
  prompt_intents: {
    unit: 'saved student turns',
    timezone: 'Asia/Singapore',
    intents: INTENTS,
    weeks: [
      {
        week_start: '2026-10-19',
        week_end: '2026-10-25',
        counts: { lecture_help: 2, improve_design: 3, project_coaching: 0, unknown: 2 },
        total: 7,
      },
      {
        week_start: '2026-10-26',
        week_end: '2026-11-01',
        counts: { lecture_help: 0, improve_design: 0, project_coaching: 0, unknown: 0 },
        total: 0,
      },
      {
        week_start: '2026-11-02',
        week_end: '2026-11-08',
        counts: { lecture_help: 1, improve_design: 1, project_coaching: 1, unknown: 0 },
        total: 3,
      },
      {
        week_start: '2026-11-09',
        week_end: '2026-11-15',
        counts: { lecture_help: 1, improve_design: 2, project_coaching: 2, unknown: 1 },
        total: 6,
      },
    ],
    coverage: 'Registered accounts only. Recorded intent, never inferred from prompt text.',
  },
};

describe('contributors prompt intents', () => {
  it('decodes the weekly stack in payload order', () => {
    const activity = adaptContributorActivity(CONTRIBUTORS_WITH_INTENTS);

    expect(activity.weeks).toHaveLength(4);
    expect(activity.prompt_intents?.intents).toEqual(INTENTS);
    expect(activity.prompt_intents?.unit).toBe('saved student turns');
    expect(activity.prompt_intents?.weeks.map((week) => week.week_start)).toEqual(
      LIVE_CONTRIBUTORS.weeks.map((week) => week.week_start),
    );
    expect(activity.prompt_intents?.weeks[0].counts.unknown).toBe(2);
    expect(activity.prompt_intents?.weeks[1].total).toBe(0);
  });

  it('marks the block unavailable, not zero, when the payload omits it', () => {
    const activity = adaptContributorActivity(LIVE_CONTRIBUTORS);

    expect(activity.weeks.map((week) => week.saved_contributions)).toEqual([7, 0, 3, 6]);
    expect(activity.prompt_intents).toBeNull();
  });

  it('refuses a non-integer count instead of defaulting it to zero', () => {
    const malformed = {
      ...CONTRIBUTORS_WITH_INTENTS,
      prompt_intents: {
        ...CONTRIBUTORS_WITH_INTENTS.prompt_intents,
        weeks: [
          {
            ...CONTRIBUTORS_WITH_INTENTS.prompt_intents.weeks[0],
            counts: { lecture_help: 2, improve_design: 3, project_coaching: 0, unknown: '2' },
          },
        ],
      },
    };

    expect(adaptContributorActivity(malformed).prompt_intents).toBeNull();
  });
});
