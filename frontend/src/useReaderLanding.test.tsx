/**
 * @vitest-environment jsdom
 */
/** One landing decision per verified account: staff pilot, Streamlit fallback, or workspace. */
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { useReader } from './useReader';
import { createReaderQueryClient } from './api/queryClient';
import { browserClient } from './api/client';

afterEach(() => vi.unstubAllGlobals());

function refused(status = 403) {
  return Response.json({ detail: 'Refused' }, { status });
}

/** Refuse both reader reads, then answer the single `/auth/me` probe. */
function stubAccount(me: { role?: string; streamlit_access: boolean }, search = '?auth_required=1') {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  const fetch = vi.fn()
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(Response.json({ authenticated: true, user: me }));
  vi.stubGlobal('fetch', fetch);
  const replace = vi.fn();
  vi.stubGlobal('location', { search, replace });
  return replace;
}

function render() {
  const client = createReaderQueryClient();
  return renderHook(() => useReader(), { wrapper: ({ children }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

it.each([
  { role: 'lecturer', label: 'lecturer' },
  { role: 'admin', label: 'admin' },
  // `/auth/me` returns the role as stored while every backend gate trims and
  // lowercases it, so a padded or mixed-case row still carries staff authority.
  { role: 'Lecturer', label: 'mixed-case lecturer' },
  { role: ' lecturer ', label: 'padded lecturer' },
  { role: ' ADMIN ', label: 'padded mixed-case admin' },
])('opens the staff React pilot for a persisted $label role', async ({ role }) => {
  const replace = stubAccount({ role, streamlit_access: true });
  const { unmount } = render();
  try {
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/lecturer/'));
    expect(replace).toHaveBeenCalledTimes(1);
  } finally { unmount(); }
});

it('keeps a profile that omits the role on the existing Streamlit fallback', async () => {
  const replace = stubAccount({ streamlit_access: true }, '?auth_refreshed=1');
  const { unmount } = render();
  try {
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/streamlit/?auth_refreshed=1'));
  } finally { unmount(); }
});

it('keeps a Streamlit-only allowlisted account on the direct Streamlit fallback', async () => {
  const replace = stubAccount({ role: 'student', streamlit_access: true }, '?auth_refreshed=1');
  const { unmount } = render();
  try {
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/streamlit/?auth_refreshed=1'));
  } finally { unmount(); }
});

it('never bounces a refused student account anywhere', async () => {
  const replace = stubAccount({ role: 'student', streamlit_access: false });
  const { result, unmount } = render();
  try {
    await waitFor(() => expect(result.current.phase).toBe('error'));
    expect(result.current.error).toBe('This account cannot access the student workspace.');
    expect(replace).not.toHaveBeenCalled();
  } finally { unmount(); }
});
