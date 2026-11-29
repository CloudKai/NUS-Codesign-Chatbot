/**
 * Session bootstrap for the real staff preview.
 *
 * The persisted profile role is the only staff authority, mirroring
 * `backend/http/app.py::current_professor`. The Streamlit access flag is
 * deliberately ignored: it is unrelated to staff authority and must not become
 * a gate.
 */

import { asOptionalString, asString, asObject } from './validate';
import { StaffApiError } from './errors';
import { STAFF_ROUTES } from './transport';

export type StaffRole = 'lecturer' | 'admin';

/** The safe `/auth/me` user object; never contains token material. */
export interface SessionAccount {
  id: string;
  email: string | null;
  displayName: string | null;
  role: string;
}

export type SessionState =
  | { kind: 'signed-out' }
  | { kind: 'forbidden'; account: SessionAccount }
  | { kind: 'signed-in'; account: SessionAccount };

/** True only for the two persisted roles the staff routes accept. */
export function isStaffRole(role: string): role is StaffRole {
  return role === 'lecturer' || role === 'admin';
}

export function adaptAccount(value: unknown): SessionAccount {
  const user = asObject(value, '/api/v1/auth/me user');
  return {
    id: asString(user.id, 'user.id'),
    email: asOptionalString(user.email, 'user.email'),
    displayName: asOptionalString(user.display_name, 'user.display_name'),
    role: asString(user.role, 'user.role'),
  };
}

/**
 * Resolve the browser session once, before any staff read.
 *
 * A 401 is an ordinary signed-out state; any other failure is rethrown so the
 * shell can distinguish "signed out" from "the API is down" and never falls
 * back to synthetic numbers.
 */
export async function loadStaffSession(request: (path: string) => Promise<unknown>): Promise<SessionState> {
  let body: unknown;
  try {
    body = await request(STAFF_ROUTES.session);
  } catch (error) {
    if (error instanceof StaffApiError && error.kind === 'unauthorized') return { kind: 'signed-out' };
    throw error;
  }

  const payload = asObject(body, '/api/v1/auth/me');
  if (payload.authenticated !== true) return { kind: 'signed-out' };
  const account = adaptAccount(payload.user);
  return isStaffRole(account.role) ? { kind: 'signed-in', account } : { kind: 'forbidden', account };
}
