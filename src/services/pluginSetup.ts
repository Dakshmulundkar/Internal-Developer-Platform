// These are public setup destinations. Never include credentials in these links.
type Setup = {
  key?: string;
  help: string;
  additionalAccess?: string;
  url?: string;
  selector?: string;
  required?: string[];
  link?: string;
  linkLabel?: string;
  guideUrl?: string;
  instancePath?: string;
  credential?: 'token' | 'API key' | 'access key' | 'app';
  webhook?: string;
};

export function credentialName(id: string) {
  // GitHub and Atlassian use the same account for more than one connector.
  const suffix: Record<string, string> = { 'github-actions': ' Actions', jira: ' Jira', bitbucket: ' Bitbucket' };
  return 'Aeither IDP' + (suffix[id] ?? '');
}

export const setup: Record<string, Setup> = {
  github: {
    key: 'GitHub access token',
    link: 'https://github.com/settings/personal-access-tokens/new?name=Aeither+IDP&contents=read',
    linkLabel: 'Create GitHub token', credential: 'token',
    help: 'Choose a fine-grained token, the repository owner and only the repositories to import. Metadata read access is automatic.',
    additionalAccess: 'For workflow status, add Actions → Read-only. Only for automation that pushes fixes and opens PRs, grant Contents and Pull requests → Read and write on those repositories.',
  },
  'github-actions': {
    key: 'GitHub access token',
    link: 'https://github.com/settings/personal-access-tokens/new?name=Aeither+IDP+Actions&actions=read',
    linkLabel: 'Create Actions token', credential: 'token',
    help: 'Choose the repository owner and only the repositories whose runs you track. Metadata read access is automatic.',
    additionalAccess: 'For workflow dispatch or reruns, change Actions to Read and write. Reading workflow files also needs Contents → Read-only.',
  },
  gitlab: {
    key: 'GitLab access token', url: 'https://gitlab.com',
    link: 'https://gitlab.com/-/user_settings/personal_access_tokens?name=Aeither+IDP&scopes=read_user',
    instancePath: '/-/user_settings/personal_access_tokens?name=Aeither+IDP&scopes=read_user',
    linkLabel: 'Create GitLab token', credential: 'token',
    help: 'Create a personal token for profile verification. For self-managed GitLab, enter the server URL below to switch the link to your instance.',
  },
  bitbucket: {
    key: 'Bitbucket API token',
    link: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    linkLabel: 'Atlassian API tokens', credential: 'token',
    help: 'Choose Create API token with scopes, select Bitbucket and allow reading your user profile. Enter your Atlassian email with the token.',
  },
  'azure-repos': {
    key: 'Azure DevOps personal access token', required: ['org'],
    guideUrl: 'https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?tabs=Windows&view=azure-devops',
    linkLabel: 'Open personal access tokens', credential: 'token',
    help: 'Enter your organization below, then open Personal Access Tokens and select New Token → Custom defined → Show all scopes. This connector lists projects.',
  },
  'azure-devops': {
    key: 'Azure DevOps personal access token', required: ['org', 'project'],
    guideUrl: 'https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?tabs=Windows&view=azure-devops',
    linkLabel: 'Open personal access tokens', credential: 'token',
    help: 'Enter the organization and project below. Open Personal Access Tokens → New Token → Custom defined. Your account must be able to view builds and build definitions.',
  },
  vercel: {
    key: 'Vercel access token', webhook: 'vercel',
    link: 'https://vercel.com/account/tokens',
    credential: 'token',
    help: 'Select the team that owns your project and choose an expiration. Click Create and paste the token here. Team tokens inherit your access.',
    additionalAccess: 'Restoring a deployment also requires permission to promote or roll back deployments in that team.',
  },
  netlify: {
    key: 'Netlify personal access token', webhook: 'netlify',
    link: 'https://app.netlify.com/user/applications/personal',
    credential: 'token',
    help: 'Use your site owner’s team or a team you belong to. Pick an expiration or select No expiration. Enable SAML team access only if your team requires it.',
    additionalAccess: 'Personal tokens inherit your permissions. Restores require permission to publish deploys.',
  },
  aws: {
    key: 'AWS secret access key', required: ['access_key_id', 'region'],
    link: 'https://console.aws.amazon.com/iam/home#/users',
    linkLabel: 'Open IAM users', credential: 'access key',
    help: 'Open a dedicated IAM user → Security credentials → Create access key. Enter the key ID, secret and region. Never use root keys.',
  },
  cloudwatch: {
    key: 'AWS secret access key', required: ['access_key_id', 'region'],
    link: 'https://console.aws.amazon.com/iam/home#/users',
    linkLabel: 'Open IAM users', credential: 'access key',
    help: 'Select a dedicated IAM user → Security credentials → Create access key. Copy both values and specify the alarm region. No log access is needed.',
  },
  gcp: {
    required: ['service_account_json', 'project_id', 'region'],
    link: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
    linkLabel: 'Open service accounts',
    help: 'Enable Cloud Deploy in the project. Grant the role to a service account. Under Keys → Add key → Create new key, choose JSON and paste the file contents.',
  },
  heroku: {
    key: 'Heroku API key',
    link: 'https://dashboard.heroku.com/account',
    linkLabel: 'Open Heroku account',
    help: 'Open Account Settings → API Key → Reveal. The key inherits your account permissions. Enter the app name to fetch releases.',
  },
  render: {
    key: 'Render API key', selector: 'Render service IDs (optional, comma-separated)',
    link: 'https://dashboard.render.com/u/settings?add-api-key',
    credential: 'API key',
    help: 'Choose the workspace that owns the service and create the key. Leave service IDs blank to match by repository and branch.',
    additionalAccess: 'For rollbacks, also grant Deploys → Run deployments → Read & write. For logs, grant Monitoring → Read.',
  },
  railway: {
    key: 'Railway account token',
    link: 'https://railway.com/account/tokens',
    linkLabel: 'Railway tokens', credential: 'token',
    help: 'Create a workspace token for the workspace that owns your deployments. Use an account token only if you need access across workspaces. Project tokens use a different authentication method.',
  },
  grafana: {
    key: 'Service account token', url: 'https://your-stack.grafana.net', webhook: 'grafana',
    instancePath: '/org/serviceaccounts',
    guideUrl: 'https://grafana.com/docs/grafana/latest/administration/service-accounts/',
    linkLabel: 'Open service accounts', credential: 'token',
    help: 'Enter the stack URL below. In Service accounts, add a Viewer, grant access to the relevant dashboard folders and alert rules, then select Add service account token.',
  },
  newrelic: {
    key: 'New Relic user key',
    link: 'https://one.newrelic.com/launcher/api-keys-ui.api-keys-launcher',
    linkLabel: 'New Relic API keys', credential: 'API key',
    help: 'Create a key of type User for an account that can view alert violations. Paste the NRAK key and enter the account ID for that account.',
  },
  datadog: {
    key: 'Datadog API key', required: ['app_key'],
    link: 'https://app.datadoghq.com/organization-settings/api-keys',
    linkLabel: 'Open API keys', credential: 'API key',
    help: 'Use a US1 API key and an application key from the same organization. Restrict the application key to reading monitors. Paste each key in its own field.',
  },
  prometheus: {
    key: 'Bearer token (optional)', url: 'https://prometheus.example.com',
    guideUrl: 'https://prometheus.io/docs/prometheus/latest/querying/api/#alerts',
    help: 'Use the server root without /api/v1. If a proxy protects the endpoint, request a bearer token from its administrator. Only leave it blank for anonymous read access.',
  },
  dynatrace: {
    key: 'Environment API token', url: 'https://your-environment.live.dynatrace.com',
    instancePath: '/ui/access-tokens',
    guideUrl: 'https://docs.dynatrace.com/latest/reference/api-environment-v2/problems/problems-get',
    linkLabel: 'Open access tokens', credential: 'token',
    help: 'In your environment, open Access Tokens → Generate new token. Select the Environment API v2 scope below and use the environment base URL.',
  },
  honeycomb: {
    key: 'Honeycomb API key',
    guideUrl: 'https://docs.honeycomb.io/get-started/plan-design/api-keys',
    credential: 'API key',
    help: 'Choose the dataset’s environment → Settings → API Keys. Create a configuration key for the trigger API and enter the dataset slug. This permission also allows changes, though Aether only reads triggers.',
  },
  elastic: {
    key: 'Kibana credential (ApiKey or Bearer prefix)', url: 'https://kibana.example.com',
    instancePath: '/app/management/security/api_keys',
    guideUrl: 'https://www.elastic.co/docs/deploy-manage/api-keys',
    linkLabel: 'Open Kibana API keys', credential: 'API key',
    help: 'Enter the Kibana base URL. In Stack Management → API Keys, create a key with read access to the relevant features in the target space, such as Observability. Paste the encoded key prefixed with “ApiKey ”.',
  },
  uptimerobot: {
    key: 'UptimeRobot API key',
    link: 'https://dashboard.uptimerobot.com/integrations',
    linkLabel: 'Open integrations', credential: 'API key',
    help: 'Open Integrations → API and copy the read-only account key for monitor status. No monitor edits are needed.',
  },
  sentry: {
    key: 'Sentry auth token', required: ['org', 'projects'],
    link: 'https://sentry.io/settings/account/api/auth-tokens/',
    linkLabel: 'Personal auth tokens', credential: 'token',
    help: 'Choose a personal auth token with Project and Issue & Event set to Read. Use the organization and project slugs from the Sentry URL.',
  },
  rollbar: {
    key: 'Rollbar project access token',
    guideUrl: 'https://docs.rollbar.com/docs/access-tokens',
    credential: 'token',
    help: 'Open your project → Settings → Project Access Tokens. Create a read token for listing items. Leave write, post_client_item and post_server_item off.',
  },
  bugsnag: {
    key: 'Bugsnag personal auth token', required: ['project_id'],
    guideUrl: 'https://bugsnagapiv2.docs.apiary.io/',
    credential: 'token',
    help: 'In your BugSnag organization, go to Settings → My account → Personal auth tokens. Use an account that can view the target project and copy its project ID.',
  },
  raygun: {
    key: 'Raygun access token',
    link: 'https://app.raygun.com/user/tokens',
    linkLabel: 'Personal access tokens', credential: 'token',
    help: 'Open User Settings → Personal Access Tokens. Use an account with access to the application. Enter its ID to avoid using the first application.',
  },
  airbrake: {
    key: 'Airbrake user token',
    link: 'https://airbrake.io/users/edit',
    linkLabel: 'Open profile',
    help: 'Copy the user key from your profile settings. It inherits your project access. Enter a project ID to select a specific project.',
  },
  pagerduty: {
    key: 'PagerDuty API user token',
    guideUrl: 'https://support.pagerduty.com/main/docs/api-access-keys',
    credential: 'token',
    help: 'In your PagerDuty workspace open My Profile → User Settings → API Access → Create API User Token. Use an account with read-only incident access. Aether checks the current user, so use a user token.',
  },
  opsgenie: {
    key: 'Opsgenie API key',
    guideUrl: 'https://support.atlassian.com/opsgenie/docs/api-key-management/',
    credential: 'API key',
    help: 'Open Settings → API key management and use an account-level key. Enable Limit to Read-Only Access and allow configuration access for the account check. Team-only keys cannot perform this check.',
  },
  statuspage: {
    key: 'Statuspage API key', required: ['page_id'],
    link: 'https://manage.statuspage.io/',
    linkLabel: 'Manage Statuspage', credential: 'API key',
    help: 'Ask the account owner to open their avatar → API info and create an organization key. Copy the target page ID. Keys may grant write access across the organization, though Aether only reads page data.',
  },
  victorops: {
    key: 'Splunk On-Call API key', required: ['api_id'],
    guideUrl: 'https://help.splunk.com/en/splunk-enterprise/alert-and-respond/splunk-on-call/introduction-to-splunk-on-call/splunk-on-call-api',
    credential: 'API key',
    help: 'Open Integrations → API in Splunk On-Call. Use the API ID and key from the same account. These credentials can have broader access than the two reads Aether performs.',
  },
  jenkins: {
    key: 'Jenkins API token', url: 'https://jenkins.example.com', required: ['username'],
    instancePath: '/me/security',
    guideUrl: 'https://www.jenkins.io/doc/book/system-administration/authenticating-scripted-clients/',
    linkLabel: 'Open user security', credential: 'token',
    help: 'Enter the Jenkins base URL. In your profile → Security → API Token, select Add new Token. Enter the username that owns it. Restrict job access to the folders you monitor.',
  },
  circleci: {
    key: 'CircleCI personal API token', selector: 'CircleCI project slug',
    link: 'https://app.circleci.com/settings/user/tokens',
    linkLabel: 'Personal API tokens', credential: 'token',
    help: 'Create a personal API token for an account that can view project pipelines and workflows. Use the project slug from CircleCI. Personal tokens inherit account permissions.',
  },
  travisci: {
    key: 'Travis CI API token', selector: 'Repository slug',
    link: 'https://app.travis-ci.com/account/preferences',
    linkLabel: 'Open preferences',
    help: 'Open Account → Preferences → API authentication. Copy the API token for an account that can view the repository, then enter owner/repository.',
  },
  teamcity: {
    key: 'TeamCity access token', url: 'https://teamcity.example.com',
    instancePath: '/profile.html?item=accessTokens',
    guideUrl: 'https://www.jetbrains.com/help/teamcity/manage-access-tokens.html',
    linkLabel: 'Open access tokens', credential: 'token',
    help: 'Enter your server URL. Open My Settings & Tools → Access Tokens and create a token restricted to the relevant projects. The account must be able to view builds.',
  },
  slack: {
    key: 'Slack bot token', required: ['channel'],
    link: 'https://api.slack.com/apps',
    linkLabel: 'Open Slack apps', credential: 'app',
    help: 'Use Connect with Slack when available. Otherwise open your app → OAuth & Permissions, add the bot scope, install to the workspace and copy the bot token. Invite the bot to the channel and enter its ID.',
    additionalAccess: 'The built-in OAuth flow also requests channels:read and users:read. Manual channel delivery only needs chat:write in channels the bot has joined.',
  },
  msteams: {
    key: 'Microsoft Graph access token', required: ['team_id', 'channel_id'],
    link: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    linkLabel: 'Open app registrations',
    help: 'Use Connect with Microsoft when available. For manual setup, use a delegated Microsoft Graph token for a user allowed to post in the channel. Copy the team and channel IDs from the channel link. An app registration alone does not issue a delegated token.',
    additionalAccess: 'The built-in sign-in flow also requests Channel.ReadBasic.All and offline_access.',
  },
  discord: {
    required: ['webhook_url'],
    guideUrl: 'https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks',
    help: 'Open the destination channel → Edit Channel → Integrations → Webhooks → New Webhook. Copy the full webhook URL. The URL itself authorizes delivery. No bot permissions are needed.',
  },
  jira: {
    key: 'Atlassian API token', url: 'https://your-team.atlassian.net', required: ['email', 'project_key'],
    link: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    linkLabel: 'Atlassian API tokens', credential: 'token',
    help: 'Create an Atlassian API token without scopes for direct Jira Cloud site authentication. Use a dedicated account limited to the target project, its email and your https://…atlassian.net site URL.',
  },
  linear: {
    key: 'Linear personal API key', required: ['team_id'],
    link: 'https://linear.app/settings/account/security',
    linkLabel: 'Security & access', credential: 'API key',
    help: 'Go to Security & access → Personal API keys. Choose a restricted key for the destination team and enter its team UUID. Full access and Admin are unnecessary.',
  },
  kubernetes: {
    required: ['kubeconfig'],
    guideUrl: 'https://kubernetes.io/docs/reference/access-authn-authz/rbac/',
    help: 'Use a kubeconfig with an HTTPS server and service account token. Bind the role to the namespace you enter. Leaving it blank requires listing pods across all namespaces. Local exec plugins are unsupported.',
  },
  argocd: {
    key: 'Argo CD API token', url: 'https://argocd.example.com',
    instancePath: '/user-info',
    guideUrl: 'https://argo-cd.readthedocs.io/en/stable/operator-manual/user-management/',
    linkLabel: 'Open User Info', credential: 'token',
    help: 'Enter the Argo CD server URL and generate a token under User Info. Limit applications to the target project. Local accounts need apiKey capability to generate tokens.',
  },
  terraform: {
    key: 'Terraform Cloud API token', required: ['org'],
    link: 'https://app.terraform.io/app/settings/tokens',
    linkLabel: 'Open user tokens', credential: 'token',
    help: 'Create a user token for a member of the organization. Limit the member to workspaces whose runs you need to view. No plan, apply or admin privileges are required.',
  },
  snyk: {
    key: 'Snyk API token', required: ['org_id'],
    link: 'https://app.snyk.io/account',
    linkLabel: 'Open account settings',
    help: 'Open Account settings → Auth Token. Use an API-enabled account with View Organization, View Projects and View Project history. Enter the organization UUID.',
  },
  sonarqube: {
    key: 'SonarQube user token', url: 'https://sonar.example.com', required: ['project_key'],
    instancePath: '/account/security',
    guideUrl: 'https://docs.sonarsource.com/sonarqube-server/user-guide/managing-tokens',
    linkLabel: 'Open account security', credential: 'token',
    help: 'Enter your server URL and open My Account → Security. Generate a User Token and enter the project key. Reading issues does not require Execute Analysis.',
  },
};

// A missing server or organization keeps the setup instructions available without
// sending users to a different tenant. Only explicit user clicks open these URLs.
export function credentialLink(id: string, server = '', organization = ''): string | undefined {
  const guide = setup[id];
  if (id === 'azure-repos' || id === 'azure-devops') {
    const org = organization.trim();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/i.test(org)) return;
    return `https://dev.azure.com/${org}/_usersSettings/tokens`;
  }
  if (!guide?.instancePath || !server.trim()) return guide?.link;
  try {
    const base = new URL(server.trim());
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return;
    return base.href.replace(/\/+$/, '') + guide.instancePath;
  } catch {
    return;
  }
}
