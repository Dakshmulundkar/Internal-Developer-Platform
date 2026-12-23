import { useState } from 'react';

export function AccountAvatar({ name, url, size = 32 }: { name: string; url?: string; size?: number }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  if (url && url !== failedUrl) {
    return <img src={url} alt="" width={size} height={size} className="rounded-full object-cover shrink-0"
      style={{ width: size, height: size }} onError={() => setFailedUrl(url)} />;
  }
  const initials = (name || '').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <span aria-hidden="true" className="grid place-items-center rounded-full shrink-0 font-semibold"
    style={{ width: size, height: size, fontSize: size * 0.37, background: 'var(--canvas)', color: 'var(--ink)' }}>
    {initials || '?'}
  </span>;
}
