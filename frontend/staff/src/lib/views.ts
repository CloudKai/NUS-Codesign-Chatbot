/** Canonical order of the six staff views; navigation and panels share it. */
export const VIEW_ORDER = ['progress', 'students', 'projects', 'thinking', 'participation', 'research'] as const;

export type ViewId = (typeof VIEW_ORDER)[number];
