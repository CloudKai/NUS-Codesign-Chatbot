/**
 * @vitest-environment jsdom
 */
/** The read-only Thinking map never offers the developer-only demo seed. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { browserClient } from './api/client';
import { ThinkingMapView } from './ThinkingMapView';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows an empty map without offering the developer seed', async () => {
  browserClient.setConfig({ baseUrl: 'https://app.test' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    owner_id: 'a', thread_id: 'n1', lanes: [], links: [], node_count: 0,
  })));
  render(<ThinkingMapView threadId="n1"/>);
  await waitFor(() => expect(screen.getByText(/Chats become lanes here/)).toBeTruthy());
  expect(screen.queryByRole('button')).toBeNull();
});
