import { describe, expect, it } from 'vitest';
import { pluginDefinitions } from '../data/seedData';
import { credentialLink, setup } from './pluginSetup';

describe('integration setup', () => {
  it('covers the catalog with permissions, instructions and HTTPS setup destinations', () => {
    const ids = pluginDefinitions.map(def => def.id.replace(/^plugin-/, ''));
    expect(ids.sort()).toEqual(Object.keys(setup).sort());
    for (const def of pluginDefinitions) {
      const id = def.id.replace(/^plugin-/, '');
      const guide = setup[id];
      expect(def.requiredPermissions.length, id).toBeGreaterThan(0);
      expect(guide.help, id).toBeTruthy();
      expect(guide.link || guide.guideUrl, id).toBeTruthy();
      for (const href of [guide.link, guide.guideUrl].filter(Boolean)) {
        const url = new URL(href!);
        expect(url.protocol).toBe('https:');
        expect(url.username + url.password).toBe('');
      }
      for (const field of guide.required ?? []) {
        expect(def.configFields?.some(f => f.key === field), id).toBe(true);
      }
    }
  });

  it('preserves hosting destinations and requests only read scopes in prefilled links', () => {
    expect(credentialLink('netlify')).toBe('https://app.netlify.com/user/applications/personal');
    expect(credentialLink('vercel')).toBe('https://vercel.com/account/tokens');
    expect(credentialLink('render')).toBe('https://dashboard.render.com/u/settings?add-api-key');
    expect(new URL(credentialLink('github')!).searchParams.get('contents')).toBe('read');
    expect(new URL(credentialLink('github-actions')!).searchParams.get('actions')).toBe('read');
    expect(new URL(credentialLink('gitlab')!).searchParams.get('scopes')).toBe('read_user');
  });

  it('keeps instance paths and validates organizations', () => {
    expect(credentialLink('jenkins', 'https://ci.example.com/jenkins/')).toBe('https://ci.example.com/jenkins/me/security');
    expect(credentialLink('gitlab', 'https://git.example.org')).toMatch(/^https:\/\/git\.example\.org\//);
    expect(credentialLink('azure-repos', '', 'my-org')).toBe('https://dev.azure.com/my-org/_usersSettings/tokens');
    expect(credentialLink('azure-devops', '', '../another')).toBeUndefined();
    expect(credentialLink('grafana')).toBeUndefined();
    expect(credentialLink('unknown')).toBeUndefined();
  });

  it.each(['javascript:alert(1)', 'http://example.org', 'https://user:pw@example.org', 'https://example.org/?key=x', 'https://example.org/#secret'])(
    'does not generate a provider link for %s', value => {
      expect(credentialLink('gitlab', value)).toBeUndefined();
    }
  );
});
