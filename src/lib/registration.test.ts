import { expect, it } from 'vitest';
import { duplicateProject, normalizeRepository, suggestEnvironment } from './registration';
import type { Project } from '../types/platform';
import type { ServiceDraft } from '../services/api';

const repo = 'Dakshmulundkar/Internal-Developer-Platform';
const draft: ServiceDraft = { name: 'Aether IDP', description: '', repo, branch: 'codex/render-singapore',
  environment: 'production', provider: 'render', services: [] };
const project: Project = { ...draft, repoName: 'https://github.com/' + repo + '.git', repoOwner: repo.split('/')[0],
  status: 'ready', ownerId: 'owner', createdAt: '', id: 'p' };

it('normalizes clone URLs and rejects other hosts', () => {
  expect(normalizeRepository(project.repoName)).toBe(repo);
  expect(normalizeRepository('git@github.com:' + repo + '.git')).toBe(repo);
  expect(normalizeRepository('https://invalid.example/' + repo)).toBe('');
});
it('recognizes a project even if the name changed', () => {
  expect(duplicateProject([project], {...draft, name:'aetheridp'})).toBe(project);
  expect(duplicateProject([project], {...draft, name:'aetheridp', branch:'main'})).toBeUndefined();
});
it('suggests production for the tracked default branch and allows changes', () => {
  expect(suggestEnvironment('main','main','aetheridp')).toBe('production');
  expect(suggestEnvironment('mihika-development','main','aetheridp')).toBe('preview');
});
