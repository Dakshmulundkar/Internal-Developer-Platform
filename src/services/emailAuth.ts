import { apiUrl } from './endpoints';

export type EmailSession = {
  access_token: string;
  refresh_token?: string | null;
  clerkId?: string;
  user?: { id: string; email: string; name: string; role: string };
};
export type EmailInput = {
  signup: boolean; name: string; email: string; password: string; code?: string;
};
export type ClerkDriver = {
  submit: (input: EmailInput) => Promise<EmailSession | 'code'>;
  resend: (signup: boolean) => Promise<void>;
  token: (sid: string) => Promise<string | null>;
  signOut: (sid: string) => Promise<void>;
};

let driver: ClerkDriver | null = null;
let ready: ((value: ClerkDriver) => void) | undefined;
const initial = new Promise<ClerkDriver>(resolve => { ready = resolve; });
export function connectClerk(value: ClerkDriver) {
  driver = value;
  ready?.(value);
  return () => { if (driver === value) driver = null; };
}

export async function emailDriver(): Promise<ClerkDriver> {
  if (driver) return driver;
  return Promise.race([initial, new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('Email sign-in is unavailable. Please reload and try again.')), 12000))]);
}

export const clerkSession = () => {
  const id = localStorage.getItem('idp_clerk_sid');
  return id?.startsWith('sess_') ? id : null;
};

export async function refreshClerk() {
  const sid = clerkSession();
  if (!sid) return false;
  try {
    const token = await (await emailDriver()).token(sid);
    if (!token || sid !== clerkSession()) return false;
    localStorage.setItem('idp_jwt', token);
    return true;
  } catch { return false; }
}

let config: Promise<string | null> | undefined;
export function emailProvider() {
  // Do not cache an error or silently send a Clerk password to the old provider.
  return config ??= fetch(apiUrl('/auth/email-config'), { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) throw Error('Email settings unavailable');
      const data = await response.json();
      return data.clerk_publishable_key as string | null;
    }).catch(error => { config = undefined; throw error; });
}
