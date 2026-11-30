/** Panel copy for the six staff views, shared by each panel and its loading state. */
import type { ViewId } from './views';

export interface SectionMeta {
  title: string;
  subtitle: string;
}

export const SECTION_META: Record<ViewId, SectionMeta> = {
  progress: {
    title: 'Since your last visit',
    subtitle: 'What changed since you last opened this, and where the class sits now.',
  },
  students: { title: 'Students', subtitle: 'Roster, saved turns, and who may benefit from a check-in.' },
  projects: {
    title: 'Chats and notebooks',
    subtitle: 'Saved chats by notebook, or on their own.',
  },
  thinking: { title: 'Critical thinking', subtitle: 'Cohort reasoning from saved assessments, scored 0–4.' },
  participation: { title: 'Participation', subtitle: 'Saved activity, not a measure of learning.' },
  research: { title: 'Research review', subtitle: 'Aggregate status for the existing audited coding workflow.' },
};
