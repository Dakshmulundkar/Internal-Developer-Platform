import { useEffect } from 'react';
import { ClerkProvider, useClerk, useSignIn, useSignUp } from '@clerk/react';
import { api } from '../services/api';
import { clerkSession, connectClerk, refreshClerk } from '../services/emailAuth';

function check(result: { error: { code?: string; message?: string; longMessage?: string } | null }) {
  const error = result.error;
  if (!error) return;
  if (error.code === 'form_identifier_exists') {
    throw Error('An account with this email already exists. Please sign in.');
  }
  if (['form_password_incorrect', 'form_identifier_not_found'].includes(error.code || '')) {
    throw Error('Invalid email or password.');
  }
  throw Error(error.longMessage || error.message || 'Email verification failed. Try again.');
}

function Session() {
  const clerk = useClerk();
  const { signUp } = useSignUp();
  const { signIn } = useSignIn();
  useEffect(() => {
    if (!clerk.loaded) return;
    async function resend(signup: boolean) {
      check(await (signup ? signUp.verifications.sendEmailCode() : signIn.mfa.sendEmailCode()));
    }
    return connectClerk({
      resend,
      token: async sid => clerk.session?.id === sid ? clerk.session.getToken({ skipCache: true }) : null,
      signOut: async sid => {
        if (clerk.session?.id === sid) await clerk.signOut({ sessionId: sid, redirectUrl: '/' });
      },
      async submit({ signup, name, email, password, code }) {
        if (code) {
          check(await (signup ? signUp.verifications.verifyEmailCode({ code }) :
            signIn.mfa.verifyEmailCode({ code })));
        } else if (signup) {
          check(await signUp.password({ emailAddress: email, password, unsafeMetadata: { name } }));
          if (signUp.status === 'missing_requirements' && signUp.unverifiedFields.includes('email_address')) {
            await resend(true);
            return 'code';
          }
        } else {
          check(await signIn.password({ emailAddress: email, password }));
          if (signIn.status === 'needs_client_trust' || signIn.status === 'needs_second_factor') {
            await resend(false);
            return 'code';
          }
        }
        const attempt = signup ? signUp : signIn;
        if (attempt.status !== 'complete') throw Error('More verification is required to finish signing in.');
        check(await attempt.finalize({ navigate: () => {} }));
        const session = clerk.session;
        if (!session) throw Error('Could not start an email session. Please try again.');
        try {
          const token = await session.getToken();
          if (!token) throw Error('Could not verify your session. Please try again.');
          const user = await api.auth.clerk(token);
          return { access_token: token, clerkId: session.id, user };
        } catch (err) {
          await session.end().catch(() => {});
          throw err;
        }
      },
    });
  }, [clerk, clerk.loaded, signIn, signUp]);
  useEffect(() => {
    const timer = setInterval(() => { if (clerkSession()) void refreshClerk(); }, 40000);
    return () => clearInterval(timer);
  }, []);
  return null;
}

export default function ClerkRuntime({ publishableKey }: { publishableKey: string }) {
  return <ClerkProvider publishableKey={publishableKey}><Session /></ClerkProvider>;
}
