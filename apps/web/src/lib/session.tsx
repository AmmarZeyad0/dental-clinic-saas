import { createContext, useContext } from 'react';

export type Role = 'owner' | 'dentist' | 'receptionist' | 'assistant';

export interface Me {
  user: { id: string; email: string; full_name: string; role: Role; color: string; mfa_enabled: boolean; must_change_password: boolean };
  clinic: {
    id: string; name: string; phone: string | null; timezone: string; currency: string; locale: 'ar' | 'en';
    day_start: string; day_end: string; working_days: number[]; subscription_status: string; trial_ends_at: string;
    reminder_template: string;
    jofotara_enabled: boolean; jofotara_track: 'income' | 'sales';
  };
  writable: boolean;
}

export const SessionContext = createContext<Me | null>(null);

export function useSession(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error('useSession outside SessionContext');
  return me;
}

/** Mirrors the API's role groups so the UI hides what the server would refuse. */
export function usePerms() {
  const { user, writable } = useSession();
  const r = user.role;
  return {
    clinicalRead: ['owner', 'dentist', 'assistant'].includes(r),
    clinicalWrite: writable && ['owner', 'dentist'].includes(r),
    billingWrite: writable && ['owner', 'receptionist'].includes(r),
    frontDesk: writable,
    owner: r === 'owner',
    ownerWrite: writable && r === 'owner',
    reports: ['owner', 'receptionist'].includes(r),
  };
}
