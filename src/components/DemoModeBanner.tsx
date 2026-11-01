import React, { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { isApiAvailable } from '../services/api';

/**
 * Top strip shown only in demo mode (no backend configured).
 * When the API is configured, nothing is shown.
 */
export const DemoModeBanner: React.FC = () => {
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || isApiAvailable()) return null;

  return (
    <div
      role="status"
      className="flex items-center justify-between gap-3 border-b border-zinc-700 bg-zinc-800/80 px-4 py-1.5 text-xs text-zinc-300"
    >
      <span className="flex min-w-0 items-center gap-2">
        <AlertTriangle size={13} className="shrink-0" />
        <span className="truncate">
          Demo mode: you&apos;re viewing sample data. Connect a backend &mdash; see Quick Start in the README.
        </span>
      </span>
      <button
        type="button"
        aria-label="Dismiss banner"
        onClick={() => setDismissed(true)}
        className="shrink-0 text-zinc-500 transition-colors hover:text-zinc-200"
      >
        <X size={14} />
      </button>
    </div>
  );
};
