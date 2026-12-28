import { lazy, Suspense, useEffect, useState } from 'react';
import { emailProvider } from '../services/emailAuth';
import { isApiAvailable } from '../services/api';

const Runtime = lazy(() => import('./ClerkRuntime'));

// Keep Clerk loading independent of social callbacks and the workspace.
export function ClerkBridge() {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    if (isApiAvailable()) void emailProvider().then(setKey).catch(() => {});
  }, []);
  return key ? <Suspense fallback={null}><Runtime publishableKey={key} /></Suspense> : null;
}
