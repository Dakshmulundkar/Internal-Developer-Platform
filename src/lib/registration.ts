import type { Project } from '../types/platform';
import type { ServiceDraft } from '../services/api';

export function repositoryLabel({ repoOwner, repoName }: Pick<Project, 'repoOwner' | 'repoName'>) {
  if (!repoName) return '—';
  return normalizeRepository(repoName) ||
    (repoOwner && !repoName.includes('/') ? repoOwner + '/' + repoName : repoName);
}

export function normalizeRepository(input: string) {
  const path = input.trim().replace(/^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/i, '')
    .replace(/\/+$/, '').replace(/\.git$/i, '');
  return /^[\w-]{1,39}\/[\w.-]{1,100}$/.test(path) && !/\/\.{1,2}$/.test(path) ? path : '';
}

export function suggestEnvironment(branch: string, defaultBranch: string, service: string): ServiceDraft['environment'] {
  const value = (service + ' ' + branch).toLowerCase();
  if (/\b(stage|staging|qa|uat)\b/.test(value)) return 'staging';
  if (/\b(preview|dev|develop|pr)\b/.test(value)) return 'preview';
  return branch === defaultBranch || /^(main|master|prod|production)$/i.test(branch) ? 'production' : 'preview';
}

export function duplicateProject(projects: Project[], draft: ServiceDraft) {
  return projects.find(p => {
    const source = normalizeRepository(p.repoName.includes('/') ? p.repoName : p.repoOwner + '/' + p.repoName);
    return (!!draft.name.trim() && p.name.trim().toLowerCase() === draft.name.trim().toLowerCase()) ||
      (!!source && source.toLowerCase() === draft.repo.toLowerCase() && p.branch === draft.branch.trim()
        && p.provider === draft.provider && p.environment === draft.environment) ||
      draft.services.some(id => id === p.vercelProjectId || id === p.netlifySiteId || p.renderServiceIds?.includes(id));
  });
}
