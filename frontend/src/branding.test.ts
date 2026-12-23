/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { courseCodeFromDocument, courseDocumentTitle, courseLabelFromDocument, DEFAULT_COURSE_CODE, DEFAULT_COURSE_LABEL, isLegacyCourseCode } from './branding';

afterEach(() => {
  document.head.querySelectorAll('meta[name="course-label"], meta[name="course-code"]').forEach(node => node.remove());
});

describe('runtime course branding', () => {
  it('uses the server-provided label and keeps the legacy fallback', () => {
    expect(courseLabelFromDocument()).toBe(DEFAULT_COURSE_LABEL);
    const meta = document.createElement('meta');
    meta.name = 'course-label';
    meta.content = '  CDE5311   Community Lab  ';
    document.head.append(meta);
    expect(courseLabelFromDocument()).toBe('CDE5311 Community Lab');
    expect(courseDocumentTitle('CDE5311 Community Lab')).toBe('CDE5311 Community Lab · Student companion');
  });

  it('falls back when the metadata is blank', () => {
    const meta = document.createElement('meta');
    meta.name = 'course-label';
    meta.content = '   ';
    document.head.append(meta);
    expect(courseLabelFromDocument()).toBe('CDE2300');
    expect(courseCodeFromDocument()).toBe(DEFAULT_COURSE_CODE);
  });

  it('keeps legacy tools keyed by module code even with a longer display title', () => {
    const label = document.createElement('meta');
    label.name = 'course-label';
    label.content = 'CDE2300 Design Thinking';
    document.head.append(label);
    const code = document.createElement('meta');
    code.name = 'course-code';
    code.content = ' CDE2300 ';
    document.head.append(code);
    expect(courseLabelFromDocument()).toBe('CDE2300 Design Thinking');
    expect(courseCodeFromDocument()).toBe('CDE2300');
    expect(isLegacyCourseCode(courseCodeFromDocument())).toBe(true);
    code.content = 'cde5311';
    expect(courseCodeFromDocument()).toBe('cde5311');
    expect(isLegacyCourseCode(courseCodeFromDocument())).toBe(false);
  });
});
