/** Runtime course branding supplied by the served pilot shell, with legacy fallback. */
export const DEFAULT_COURSE_LABEL = 'CDE2300';
export const DEFAULT_COURSE_CODE = 'CDE2300';

function metaContent(doc: Pick<Document, 'querySelector'>, name: string): string {
  const value = doc.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? '';
  return value.replace(/\s+/g, ' ').trim();
}

export function courseLabelFromDocument(
  doc: Pick<Document, 'querySelector'> = document,
): string {
  return metaContent(doc, 'course-label') || DEFAULT_COURSE_LABEL;
}

export function courseCodeFromDocument(
  doc: Pick<Document, 'querySelector'> = document,
): string {
  return metaContent(doc, 'course-code') || DEFAULT_COURSE_CODE;
}

export function isLegacyCourseCode(code: string): boolean {
  return code.replace(/\s+/g, '').toUpperCase() === DEFAULT_COURSE_CODE;
}

export function courseDocumentTitle(label: string): string {
  return `${label} · Student companion`;
}
