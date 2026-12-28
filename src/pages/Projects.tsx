import { SiNetlify, SiRender, SiVercel } from 'react-icons/si';
import { PluginIcon } from '../components/PluginIcon';
import { SiGithub } from 'react-icons/si';
import React, { useState, useCallback, useRef, useEffect } from 'react';
import { usePlatform } from '../context/PlatformContext';
import { 
  Search, Plus, ArrowRight, FolderGit2, MoreVertical, Trash2, Archive, History, RotateCcw
} from 'lucide-react';
import type { Project, DeploymentStatus } from '../types/platform';
import { repositoryLabel } from '../lib/registration';

import { ProjectArchive, type ProjectAction } from '../components/ProjectArchive';

export const Projects: React.FC = () => {
  const { user, projects, navigateTo, deployments, pluginInstallations, theme, archivedProjects } = usePlatform();
  const [searchTerm, setSearchTerm] = useState('');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [archived, setArchived] = useState(false);
  const [dialog, setDialog] = useState<{ project: Project; action: ProjectAction } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    if (openMenuId) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [openMenuId]);

  // Helper to retrieve status badge styles
  const getStatusBadge = useCallback((status: DeploymentStatus) => {
    switch (status) {
      case 'ready':
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-semibold font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            ACTIVE
          </span>
        );
      case 'failed':
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-semibold font-mono text-red-400 bg-red-500/10 border border-red-500/20 px-2 py-0.5 rounded-full animate-pulse">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
            FAILING
          </span>
        );
      case 'building':
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-semibold font-mono text-blue-400 bg-blue-500/10 border border-blue-500/20 px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-ping"></span>
            BUILDING
          </span>
        );
      case 'queued':
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-semibold font-mono text-zinc-500 bg-white/5 border border-white/[0.06] px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-500"></span>
            QUEUED
          </span>
        );
      case 'rolled_back':
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-semibold font-mono text-purple-400 bg-purple-500/10 border border-purple-500/25 px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-purple-500"></span>
            RECOVERED
          </span>
        );
      default:
        return (
          <span className="flex items-center gap-1.5 text-[10px] font-semibold font-mono text-zinc-500 bg-white/5 border border-white/[0.06] px-2 py-0.5 rounded-full">
            <span className="w-1.5 h-1.5 rounded-full bg-zinc-500"></span>
            CANCELED
          </span>
        );
    }
  }, []);

  const releases = React.useMemo(() => {
    const byProject = new Map<string, typeof deployments>();
    for (const deployment of deployments) {
      const items = byProject.get(deployment.projectId) ?? [];
      items.push(deployment);
      byProject.set(deployment.projectId, items);
    }
    return byProject;
  }, [deployments]);

  const getLastDeployInfo = (projectId: string) => {
    const latest = releases.get(projectId)?.[0];
    if (!latest) return 'No deployments';
    const date = new Date(latest.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
    return latest.version + ' · ' + date;
  };

  // Handle card click — navigate to project details
  const handleCardClick = useCallback((projectId: string) => {
    navigateTo('project-details', { projectId });
  }, [navigateTo]);

  // Toggle 3-dot menu
  const handleMenuToggle = useCallback((e: React.MouseEvent, projectId: string) => {
    e.stopPropagation();
    setOpenMenuId(prev => prev === projectId ? null : projectId);
  }, []);

  const show = (e: React.MouseEvent, project: Project, action: ProjectAction) => {
    e.stopPropagation();
    setOpenMenuId(null);
    setDialog({ project, action });
  };

  const filteredProjects = (archived ? archivedProjects : projects).filter(project => {
    const matchesSearch = project.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      project.repoName.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesProvider = providerFilter === 'all' || project.provider === providerFilter;
    const matchesStatus = statusFilter === 'all' || project.status === statusFilter;
    return matchesSearch && matchesProvider && matchesStatus;
  });

  return (
    <div className="space-y-6">
      <div className="portal-segments" role="group" aria-label="Project archive">
        {[false, true].map(value => <button key={String(value)} aria-pressed={archived === value}
          onClick={() => { setArchived(value); setOpenMenuId(null); setSearchTerm(''); setProviderFilter('all'); setStatusFilter('all'); }}>
          {value ? 'Archived' : 'Active'}
        </button>)}
      </div>
      {dialog && <ProjectArchive project={dialog.project} action={dialog.action} close={() => setDialog(null)}/>}
      <div className="portal-toolbar">
        {/* Search & Filters */}
        <div className="flex flex-wrap items-center gap-3 flex-1 max-w-2xl">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-3 top-2.5 text-zinc-600" size={16} />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search projects or repositories…"
              className="w-full bg-black/30 border border-white/[0.06] text-zinc-100 placeholder-zinc-600 focus:border-white/20 focus:outline-none rounded-md text-xs font-mono py-2 pl-10 pr-4"
            />
          </div>
          
          <div className="flex items-center gap-2">
            <select
              aria-label="Filter projects by provider"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              className="bg-black/30 border border-white/[0.06] text-zinc-300 focus:outline-none focus:border-white/20 rounded-md p-2 text-xs"
            >
              <option value="all">All Providers</option>
              <option value="vercel">Vercel</option>
              <option value="netlify">Netlify</option>
              <option value="render">Render</option>
            </select>

            <select
              aria-label="Filter projects by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="bg-black/30 border border-white/[0.06] text-zinc-300 focus:outline-none focus:border-white/20 rounded-md p-2 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="ready">Active</option>
              <option value="failed">Failing</option>
              <option value="building">Building</option>
              <option value="rolled_back">Recovered</option>
            </select>
          </div>
        </div>

        {/* Add Project Button */}
        <button
          onClick={() => navigateTo('create-project')}
          className="portal-primary font-medium py-2 px-4 rounded-lg text-xs transition-all flex items-center justify-center gap-1.5"
        >
          <Plus size={14} />
          Register Service
        </button>
      </div>

      {/* Services List */}
      {filteredProjects.length === 0 ? (
        <div className="portal-panel p-12 text-center max-w-lg mx-auto">
          <FolderGit2 className="mx-auto text-zinc-600 mb-3" size={32} />
          <h3 className="text-sm font-semibold text-white mb-1">{archived && !archivedProjects.length ? 'No archived projects' : 'No matching projects'}</h3>
          <p className="text-xs text-zinc-400 mb-4">
            {archived ? 'Archived projects keep their history here.' : 'Try another filter or register a new service.'}
          </p>
          <button
            onClick={() => archived ? setArchived(false) : navigateTo('create-project')}
            className="portal-secondary text-zinc-200 font-medium py-1.5 px-3 rounded text-xs transition-all"
          >
            {archived ? 'View active projects' : 'Register service'}
          </button>
        </div>
      ) : (
        <div className="portal-catalog">
          {filteredProjects.map((project) => (
            <div 
              key={project.id}
              onClick={e => archived ? show(e, project, 'history') : handleCardClick(project.id)}
              className={`relative project-card portal-panel cursor-pointer ${
                openMenuId === project.id ? 'z-20' : ''
              } ${
                project.status === 'failed' 
                  ? 'border-red-500/20 hover:border-red-500/40' 
                  : 'border-white/[0.06] hover:border-white/10'
              }`}
            >
              {/* Card Header */}
              <div className="p-5 border-b border-white/[0.06]">
                <div className="flex justify-between items-center gap-2 mb-2">
                  <span className="project-mark">{project.provider === 'render' ? <SiRender /> : project.provider === 'netlify' ? <SiNetlify /> : <SiVercel />}</span>
                  <h4 className="font-semibold text-white text-sm truncate flex-1">
                    {project.name}
                  </h4>
                  <div className="flex items-center gap-2 shrink-0">
                    {project.archivedAt ? <span className="text-xs text-zinc-400">Archived</span> : getStatusBadge(project.status)}
                    {/* 3-dot menu */}
                    <div hidden={project.ownerId !== user?.id} className="relative" ref={openMenuId === project.id ? menuRef : null}>
                      <button
                        onClick={(e) => handleMenuToggle(e, project.id)}
                        className={`p-1 rounded-md transition-colors ${theme === 'light' ? 'text-zinc-400 hover:bg-black/[0.06] hover:text-zinc-700' : 'text-zinc-500 hover:bg-white/10 hover:text-zinc-300'}`}
                        aria-expanded={openMenuId === project.id} aria-label="Project options"
                      >
                        <MoreVertical size={14} />
                      </button>
                      {openMenuId === project.id && (
                        <div className={`absolute right-0 top-full mt-1 z-50 rounded-lg shadow-2xl py-1 min-w-[150px] animate-in fade-in slide-in-from-top-1 duration-150 ${theme === 'light' ? 'bg-white border border-black/[0.08] shadow-black/10' : 'bg-zinc-900 border border-white/[0.08] shadow-black/50'}`}>
                          {archived ? <button onClick={e => show(e, project, 'purge')}
                            className="flex w-full items-center gap-2 px-3 py-3 text-xs whitespace-nowrap text-red-400 hover:bg-red-500/10">
                            <Trash2 size={14}/>Delete permanently
                          </button> : <button onClick={e => show(e, project, 'archive')}
                            className="flex w-full items-center gap-2 px-3 py-3 text-xs whitespace-nowrap hover:bg-[var(--hover)]">
                            <Archive size={14}/>Archive project
                          </button>}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <p className="text-zinc-400 text-xs line-clamp-2 min-h-5 leading-normal mt-1.5">{project.description}</p>
              </div>

              {/* Card Meta Body */}
              <div className="project-meta p-5 space-y-3">
                {/* Repository details */}
                <div className="flex justify-between text-xs">
                  <span className="text-zinc-500">Repository</span>
                  <div className="flex items-center justify-end gap-1 min-w-0 pl-2 font-mono text-[10px] text-zinc-300">
                    <SiGithub size={14} className="text-zinc-400 shrink-0" />
                    <span>{repositoryLabel(project)}</span>
                  </div>
                </div>

                {/* Integration provider */}
                <div className="flex justify-between text-xs">
                  <span className="text-zinc-500">Hosting Provider</span>
                  <div className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-300">
                    <span className={`px-1.5 py-0.5 rounded text-[8px] font-bold font-mono tracking-wider uppercase ${
                      project.provider === 'vercel' ? 'bg-black/40 text-zinc-200 border border-white/10' : 'bg-teal-500/10 text-teal-400 border border-teal-500/20'
                    }`}>
                      {project.provider}
                    </span>
                    <span>{project.environment}</span>
                  </div>
                </div>

                {/* Branch */}
                <div className="flex justify-between text-xs">
                  <span className="text-zinc-500">Target Branch</span>
                  <span className="font-mono text-[10px] text-zinc-400 bg-black/20 border border-white/5 px-1.5 py-0.5 rounded">
                    {project.branch}
                  </span>
                </div>

                {/* Last Deployment */}
                <div className="flex justify-between text-xs">
                  <span className="text-zinc-500">Last Deploy</span>
                  <span className="font-mono text-[10px] text-zinc-300">{getLastDeployInfo(project.id)}</span>
                </div>

                {/* Active plugins */}
                {(() => {
                  const pluginsForProject = pluginInstallations.filter(p => p.enabledForProjects.includes(project.id));
                  if (pluginsForProject.length === 0) return null;
                  return (
                    <div className="flex justify-between text-xs items-center">
                      <span className="text-zinc-500">Plugins</span>
                      <div className="flex gap-1">
                        {pluginsForProject.slice(0, 4).map(p => (
                          <span key={p.id} className={`text-[8px] font-black font-mono px-1.5 py-0.5 rounded border ${
                            p.status === 'connected' ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20' :
                            p.status === 'error' ? 'text-red-400 bg-red-500/10 border-red-500/20' :
                            'text-zinc-500 bg-white/5 border-white/[0.06]'
                          }`} title={p.pluginName} aria-label={p.pluginName}><PluginIcon id={p.pluginId} label={p.pluginName.slice(0, 2).toUpperCase()} size={14} /></span>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {releases.has(project.id) && (
                <div className="release-strip">
                  <span>Recent builds</span>
                  <div aria-label="Recent builds, oldest to newest">
                    {releases.get(project.id)!.slice(0, 18).reverse().map(d => (
                      <button key={d.id} data-status={d.status}
                        title={d.version + ' · ' + d.status} aria-label={d.version + ' ' + d.status}
                        onClick={event => {
                          event.stopPropagation();
                          navigateTo('deployment-details', { deploymentId: d.id });
                        }} />
                    ))}
                  </div>
                </div>
              )}

              {/* Card Footer Actions */}
              <div className="px-5 py-3.5 border-t border-white/[0.06] flex flex-wrap gap-2 items-center justify-between">
                {archived ? project.ownerId === user?.id && <button className="portal-secondary px-3 py-2 text-xs flex gap-1.5 items-center"
                  onClick={e => show(e, project, 'restore')}><RotateCcw size={13}/>Restore</button>
                  : <button className="text-xs font-medium text-zinc-400 flex items-center gap-1">Manage Project <ArrowRight size={12} /></button>}
                <button onClick={e => show(e, project, 'history')} className="text-xs flex items-center gap-1.5 py-2 text-zinc-300">
                  <History size={14}/>View history
                </button>

                {!archived && project.status === 'failed' && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      navigateTo('ai-assistant', { projectId: project.id });
                    }}
                    className="text-xs font-medium text-red-400 hover:text-red-300 hover:underline transition-colors flex items-center gap-1"
                  >
                    Diagnose Build
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
