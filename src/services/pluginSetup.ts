// Match credential names and destinations to the server adapters.
type Setup = {
  key?: string;
  help: string;
  url?: string;
  selector?: string;
  required?: string[];
  link?: string;
  createOnConnect?: 'token' | 'API key';
  webhook?: string;
};

const aws = { key: 'AWS secret access key', required: ['access_key_id', 'region'] };
const github = { key: 'GitHub access token', link: 'https://github.com/settings/tokens' };
const azure = { key: 'Azure DevOps personal access token' };
export const credentialName = 'Aeither IDP';

export const setup: Record<string, Setup> = {
  github: { ...github, help: 'Use the existing GitHub connection or a token for the repositories you want to access.' },
  'github-actions': { ...github, help: 'Allow Actions read access to inspect runs. Grant write access only for dispatching workflows.' },
  gitlab: { key: 'GitLab access token', help: 'Allow read access to your profile. Leave the URL blank for GitLab.com.', url: 'https://gitlab.com' },
  bitbucket: { key: 'Bitbucket API token', help: 'Pair an API token with your Atlassian account email. Leave the email blank only for bearer tokens.' },
  'azure-repos': { ...azure, help: 'Use a token with code read access. Enter the organization name without the URL.', required: ['org'] },
  'azure-devops': { ...azure, help: 'Allow access to builds in your Azure DevOps project.', required: ['org', 'project'] },
  vercel: {
    key: 'Vercel access token', createOnConnect: 'token', webhook: 'vercel',
    link: 'https://vercel.com/account/tokens',
    help: `Name the token “${credentialName}” and select the team that owns your project. Choose an expiration, click Create, then copy the token and paste it below.`,
  },
  netlify: {
    key: 'Netlify personal access token', createOnConnect: 'token', webhook: 'netlify',
    link: 'https://app.netlify.com/user/applications/personal',
    help: `In Netlify, enter “${credentialName}” as the description. Choose an expiration date for better security or select “No expiration”. Allow team access if required, generate the token, then paste it below.`,
  },
  aws: { ...aws, help: 'Use an IAM key with read access to CodeDeploy deployments in the selected region.' },
  cloudwatch: { ...aws, help: 'Allow the IAM identity to describe CloudWatch alarms in this region.' },
  gcp: { help: 'Paste a service account JSON key with Cloud Deploy read access. Choose the project and region that contain your pipelines.', required: ['service_account_json','project_id','region'] },
  heroku: { key: 'Heroku API key', help: 'Use the key from account settings. Enter an app name to limit the releases shown.' },
  render: {
    key: 'Render API key', createOnConnect: 'API key',
    link: 'https://dashboard.render.com/u/settings?add-api-key',
    help: `Name the key “${credentialName}” and select your workspace. Give Services and Deploys read access. For rollbacks, set Deploys to Read & write. Create the key and paste it below. Leave service IDs blank to match by repository and branch.`,
    selector: 'Render service IDs (optional, comma-separated)',
  },
  railway: { key: 'Railway account token', help: 'Use an account token that can read your Railway projects and deployments.' },
  grafana: { key: 'Service account token', url: 'https://your-stack.grafana.net', help: 'Use the Grafana instance URL and give the service account read access to dashboards and alerts.', webhook: 'grafana' },
  newrelic: { key: 'New Relic user key', help: 'Use a user key beginning with NRAK. Include an account ID to fetch violations.' },
  datadog: { key: 'Datadog API key', help: 'Use API and application keys from the same organization with monitor read access.', required: ['app_key'] },
  prometheus: { key: 'Bearer token (optional)', url: 'https://prometheus.example.com', help: 'Use the server root without /api/v1. Leave the token blank only if the server permits anonymous reads.' },
  dynatrace: { key: 'Environment API token', url: 'https://your-environment.live.dynatrace.com', help: 'Allow problem reads in this environment.' },
  honeycomb: { key: 'Honeycomb API key', help: 'Choose a key with trigger read access. Enter the dataset slug for trigger data.' },
  elastic: { key: 'Encoded Elasticsearch API key', url: 'https://your-cluster.example.com', help: 'Use the Elasticsearch endpoint and a key with cluster monitoring access.' },
  uptimerobot: { key: 'UptimeRobot API key', help: 'Use an account key with read access to the monitors you want to follow.' },
  sentry: { key: 'Sentry auth token', help: 'Use a token with project and issue read access. Copy the slugs from the project URL.', required: ['org','projects'] },
  rollbar: { key: 'Rollbar project access token', help: 'Use a project token with read access to items.' },
  bugsnag: { key: 'Bugsnag personal auth token', help: 'Use a personal token for the data API and the project ID for error monitoring.', required: ['project_id'] },
  raygun: { key: 'Raygun access token', help: 'Give the token read access to applications and error groups.' },
  airbrake: { key: 'Airbrake user token', help: 'Use a user token for the project API, separate from the error reporting key.' },
  pagerduty: { key: 'PagerDuty REST API key', help: 'Use a read-only REST key to view incidents.' },
  opsgenie: { key: 'Opsgenie API key', help: 'Enable read access for alerts on the integration.' },
  statuspage: { key: 'Statuspage API key', help: 'Choose the page whose incidents you want to read.', required: ['page_id'] },
  victorops: { key: 'Splunk On-Call API key', help: 'Copy the API ID and key from the same REST integration.', required: ['api_id'] },
  jenkins: { key: 'Jenkins API token', url: 'https://jenkins.example.com', help: 'Use a Jenkins account with job read access and generate its API token.', required: ['username'] },
  circleci: { key: 'CircleCI personal API token', help: 'Use the project slug shown by CircleCI, for example gh/owner/repository.', selector: 'CircleCI project slug' },
  travisci: { key: 'Travis CI API token', help: 'Enter the repository as owner/repository.', selector: 'Repository slug' },
  teamcity: { key: 'TeamCity access token', help: 'Give the token access to the builds you want to read.', url: 'https://teamcity.example.com' },
  slack: { key: 'Slack bot token', help: 'Invite the bot to the channel and grant chat:write to send notifications. Use the channel ID for private channels.', required: ['channel'] },
  msteams: { key: 'Microsoft Graph access token', help: 'Use a delegated Graph token with User.Read and ChannelMessage.Send. Copy the destination IDs from the Teams channel link.', required: ['team_id','channel_id'] },
  discord: { help: 'Create a webhook in the channel integrations settings and paste its full URL. Checking it sends no message.', required: ['webhook_url'] },
  jira: { key: 'Atlassian API token', help: 'Use the email linked to the token and a project that permits issue creation.', url: 'https://your-team.atlassian.net', required: ['email','project_key'] },
  linear: { key: 'Linear personal API key', help: 'Use an account with permission to create issues in the destination team.', required: ['team_id'] },
  kubernetes: { help: 'Paste a kubeconfig with a reachable HTTPS server and a read-only service account token. Local exec helpers are unavailable.', required: ['kubeconfig'] },
  argocd: { key: 'Argo CD API token', help: 'Use a token that can list applications on this server.', url: 'https://argocd.example.com' },
  terraform: { key: 'Terraform Cloud API token', help: 'Use a token with read access to the organization and its workspaces.', required: ['org'] },
  snyk: { key: 'Snyk API token', help: 'Use the organization UUID and a token with project read access.', required: ['org_id'] },
  sonarqube: { key: 'SonarQube user token', help: 'Provide the server root and project key for issue reads.', url: 'https://sonar.example.com', required: ['project_key'] },
};
