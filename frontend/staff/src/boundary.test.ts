/**
 * Boundary guard for the live staff entry.
 *
 * The real entry must be able to ship without any synthetic fixture in its
 * module graph, must not treat `streamlit_access` as staff authority, and must
 * read only the allow-listed staff routes over a cookie transport. Text is
 * imported with Vite `?raw`, so this test checks the shipped sources directly.
 */
import { describe, expect, it } from 'vitest';
import realEntry from './real.tsx?raw';
import shell from './RealStaffShell.tsx?raw';
import app from './App.tsx?raw';
import sectionStatus from './components/SectionStatus.tsx?raw';
import httpClient from './api/httpClient.ts?raw';
import adapters from './api/adapters.ts?raw';
import session from './api/session.ts?raw';
import transport from './api/transport.ts?raw';
import { STAFF_ROUTES } from './api/transport';

const liveModules: Record<string, string> = {
  'real.tsx': realEntry,
  'RealStaffShell.tsx': shell,
  'App.tsx': app,
  'components/SectionStatus.tsx': sectionStatus,
  'api/httpClient.ts': httpClient,
  'api/adapters.ts': adapters,
  'api/session.ts': session,
  'api/transport.ts': transport,
};

describe('live staff module boundary', () => {
  it('keeps every synthetic fixture out of the live module graph', () => {
    for (const [name, source] of Object.entries(liveModules)) {
      expect(source, name).not.toMatch(/from '\.{1,2}\/.*(fixture|syntheticClient)'/);
      expect(source, name).not.toMatch(/SYNTHETIC_/);
    }
  });

  it('never treats streamlit_access as the staff gate', () => {
    for (const [name, source] of Object.entries(liveModules)) {
      expect(source, name).not.toMatch(/streamlit_access/);
    }
  });

  it('reads only the allow-listed staff routes over a cookie transport', () => {
    expect(Object.values(STAFF_ROUTES)).toEqual([
      '/api/v1/auth/me',
      '/api/v1/professor/overview',
      '/api/v1/professor/contributors',
      '/api/v1/professor/follow-up',
      '/api/v1/professor/projects?page=1&page_size=25',
      '/api/v1/professor/students',
      '/api/v1/professor/critical-thinking',
      '/api/v1/professor/engagement',
      '/api/v1/professor/research/summary',
    ]);
    expect(transport).toContain("credentials: 'include'");
    expect(transport).toContain("cache: 'no-store'");
    expect(transport).toContain("method: 'GET'");
    // No storage, SDK or direct data access in the browser client.
    for (const [name, source] of Object.entries(liveModules)) {
      expect(source, name).not.toMatch(/localStorage\.(set|get)Item\('(token|access|id_token)/);
      expect(source, name).not.toMatch(/(sqlite|boto3|openai|langchain|langgraph)/i);
    }
  });
});
