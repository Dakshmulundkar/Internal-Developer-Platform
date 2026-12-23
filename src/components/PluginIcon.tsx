import type { IconType } from 'react-icons';
import { alertSourceLabel } from '../lib/alertUtils';
import { BsMicrosoftTeams } from 'react-icons/bs';
import { VscAzureDevops, VscAzure } from 'react-icons/vsc';
import {
  SiAirbrake, SiAmazoncloudwatch, SiAmazonwebservices, SiArgo, SiBitbucket, SiBugsnag,
  SiCircleci, SiDatadog, SiDiscord, SiDynatrace, SiElastic, SiGithub, SiGithubactions,
  SiGitlab, SiGooglecloud, SiGrafana, SiHeroku, SiJenkins, SiJira, SiKubernetes,
  SiLinear, SiNetlify, SiNewrelic, SiOpsgenie, SiPagerduty, SiPrometheus, SiRailway,
  SiRender, SiSentry, SiSlack, SiSnyk, SiSonarqube, SiStatuspage, SiTeamcity, SiTerraform,
  SiTravisci, SiVercel,
} from 'react-icons/si';

const logos: Record<string, IconType> = {
  github: SiGithub, gitlab: SiGitlab, bitbucket: SiBitbucket, 'azure-repos': VscAzure,
  vercel: SiVercel, netlify: SiNetlify, aws: SiAmazonwebservices, gcp: SiGooglecloud,
  'azure-devops': VscAzureDevops, heroku: SiHeroku, render: SiRender, railway: SiRailway,
  grafana: SiGrafana, newrelic: SiNewrelic, datadog: SiDatadog, prometheus: SiPrometheus,
  dynatrace: SiDynatrace, cloudwatch: SiAmazoncloudwatch, elastic: SiElastic, sentry: SiSentry,
  bugsnag: SiBugsnag, airbrake: SiAirbrake, pagerduty: SiPagerduty, opsgenie: SiOpsgenie,
  statuspage: SiStatuspage, 'github-actions': SiGithubactions, jenkins: SiJenkins,
  circleci: SiCircleci, travisci: SiTravisci, teamcity: SiTeamcity, slack: SiSlack,
  msteams: BsMicrosoftTeams, discord: SiDiscord, jira: SiJira, linear: SiLinear,
  kubernetes: SiKubernetes, argocd: SiArgo, terraform: SiTerraform, snyk: SiSnyk, sonarqube: SiSonarqube,
};

export function PluginIcon({ id, label, size = 21 }: { id: string; label: string; size?: number }) {
  const key = id.toLowerCase().replace(/^plugin-/, '');
  const Logo = Object.hasOwn(logos, key) ? logos[key] : undefined;
  return Logo ? <Logo size={size} aria-hidden="true" /> : <span>{label}</span>;
}

export function SourceIcon({ source, size = 14 }: { source: string; size?: number }) {
  return (
    <span className="source-icon" role="img" title={source} aria-label={source}>
      <PluginIcon id={source} label={alertSourceLabel(source)} size={size} />
    </span>
  );
}
