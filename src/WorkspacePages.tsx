import type { PageType } from './context/PlatformContext';
import { Dashboard } from './pages/Dashboard';
import { Projects } from './pages/Projects';
import { CreateProjectWizard } from './pages/CreateProjectWizard';
import { ProjectDetails } from './pages/ProjectDetails';
import { Deployments } from './pages/Deployments';
import { DeploymentDetails } from './pages/DeploymentDetails';
import { Incidents } from './pages/Incidents';
import { RollbackRecovery } from './pages/RollbackRecovery';
import { AIAssistant } from './pages/AIAssistant';
import { Notifications } from './pages/Notifications';
import { Settings } from './pages/Settings';
import { Integrations } from './pages/Integrations';
import { PluginConfig } from './pages/PluginConfig';
import { Monitoring } from './pages/Monitoring';
import { Automation } from './pages/Automation';
import { ScheduledTasks } from './pages/ScheduledTasks';

// Sidebar navigation swaps already-loaded components without a network boundary.
export default function WorkspacePages({ currentPage }: { currentPage: PageType }) {
  switch (currentPage) {
    case 'dashboard':          return <Dashboard />;
    case 'projects':           return <Projects />;
    case 'create-project':     return <CreateProjectWizard />;
    case 'project-details':    return <ProjectDetails />;
    case 'deployments':        return <Deployments />;
    case 'deployment-details': return <DeploymentDetails />;
    case 'incidents':          return <Incidents />;
    case 'rollback-recovery':  return <RollbackRecovery />;
    case 'ai-assistant':       return <AIAssistant />;
    case 'notifications':      return <Notifications />;
    case 'settings':           return <Settings />;
    case 'integrations':       return <Integrations />;
    case 'plugin-config':      return <PluginConfig />;
    case 'monitoring':         return <Monitoring />;
    case 'automation':         return <Automation />;
    case 'scheduled-tasks':    return <ScheduledTasks />;
    case 'login':
    default:                   return <Dashboard />;
  }
}
