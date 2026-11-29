/**
 * Injected local client for the synthetic staff preview.
 *
 * It returns synthetic fixtures behind the same async method names and payload
 * shapes as the protected lecturer API. It performs no network request and is
 * not an authentication boundary; the shell labels it as synthetic throughout.
 * The live client lives in `httpClient.ts` and never imports this module.
 */
import {
  SYNTHETIC_CONTRIBUTORS,
  SYNTHETIC_CRITICAL_THINKING,
  SYNTHETIC_ENGAGEMENT,
  SYNTHETIC_FOLLOW_UP,
  SYNTHETIC_OVERVIEW,
  SYNTHETIC_PROJECTS,
  SYNTHETIC_RESEARCH,
  SYNTHETIC_STUDENTS,
} from './fixture';
import type { StaffClient } from './types';

const resolved = <T,>(value: T): Promise<T> => Promise.resolve(structuredClone(value));

/** Build the local synthetic client used by the preview and its tests. */
export function createSyntheticStaffClient(): StaffClient {
  return {
    overview: () => resolved(SYNTHETIC_OVERVIEW),
    contributors: () => resolved(SYNTHETIC_CONTRIBUTORS),
    followUp: () => resolved(SYNTHETIC_FOLLOW_UP),
    projects: () => resolved(SYNTHETIC_PROJECTS),
    students: () => resolved(SYNTHETIC_STUDENTS),
    criticalThinking: () => resolved(SYNTHETIC_CRITICAL_THINKING),
    engagement: () => resolved(SYNTHETIC_ENGAGEMENT),
    researchSummary: () => resolved(SYNTHETIC_RESEARCH),
  };
}
