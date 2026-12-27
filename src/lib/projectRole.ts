import type { Project, TeamMember, ProjectRole } from '../types/platform';

export function projectRole(project: Pick<Project, 'id' | 'ownerId'> | undefined,
  members: Pick<TeamMember, 'projectId' | 'userId' | 'status' | 'role'>[], uid?: string): ProjectRole {
  if (!project || !uid) return 'viewer';
  if (project.ownerId === uid) return 'admin';
  return members.find(m => m.projectId === project.id && m.userId === uid && m.status === 'accepted')?.role ?? 'viewer';
}
