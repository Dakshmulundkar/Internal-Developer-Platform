<div align="center">

<h1>Aether IDP</h1>
<p><strong>Internal Developer Platform for Self-Service Delivery and Recovery</strong></p>

<p>
  <a href="https://github.com/Dakshmulundkar/Internal-Developer-Platform/actions"><img src="https://img.shields.io/github/actions/workflow/status/Dakshmulundkar/Internal-Developer-Platform/build-push.yml?label=CI&style=flat-square" alt="CI"></a>
  <img src="https://img.shields.io/badge/version-0.6-blue?style=flat-square" alt="Version">
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react" alt="React">
  <img src="https://img.shields.io/badge/FastAPI-Python_3.11-009688?style=flat-square&logo=fastapi" alt="FastAPI">
  <img src="https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?style=flat-square&logo=supabase" alt="Supabase">
  <img src="https://img.shields.io/badge/ArgoCD-GitOps-EF7B4D?style=flat-square&logo=argo" alt="ArgoCD">
  <img src="https://img.shields.io/badge/license-MIT-green?style=flat-square" alt="License">
</p>

<p>A centralized control-plane web platform for software teams to manage, monitor, and recover applications deployed on external cloud providers — built as a final-year engineering project.</p>

</div>

---

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Windows](#windows-powershell)
  - [Linux / macOS](#linux--macos)
  - [Environment Variables](#environment-variables)
- [Running the App](#running-the-app)
  - [Demo Mode](#demo-mode-no-backend)
  - [Local Full-Stack](#local-full-stack)
  - [Docker Compose](#docker-compose)
  - [Kubernetes + ArgoCD](#kubernetes--argocd)
- [Database Setup](#database-setup)
- [Pages and Modules](#pages-and-modules)
- [Plugin System](#plugin-system)
- [AI Assistant](#ai-assistant)
- [GitOps Pipeline](#gitops-pipeline)
- [Configuration Reference](#configuration-reference)
- [Diagnostics](#diagnostics)
- [Troubleshooting](#troubleshooting)
- [Roadmap](#roadmap)
- [Author](#author)

---

## Overview

Aether IDP is a **control-plane web application** — it does not host your applications. Your code keeps running on Vercel or Netlify; Aether connects through APIs and webhooks giving your team one place for deployments, incidents, and rollbacks.

```
Your App (Vercel / Netlify)
        |  events and webhooks
        v
  Aether IDP Backend (FastAPI)
  |-- Collects deployment events
  |-- Normalizes monitoring alerts (Grafana, Datadog, Sentry)
  |-- Opens incident tickets automatically
  |-- Runs AI root-cause analysis
  +-- Triggers rollbacks via provider APIs
        |
        v
  Aether IDP Web Portal (React)
  One dashboard for all of it
```

---

## Key Features

| Feature | Description |
|---------|-------------|
| **Unified Dashboard** | Deployment charts, incident trends, 5-provider health panel, audit trail |
| **Plugin Marketplace** | Grafana, Datadog, Sentry, GitHub, Vercel, Netlify — each with auth, config, and sync |
| **Incident Management** | Auto-created tickets with severity, timeline, comments, feedback, AI remediation |
| **AI Diagnosis** | OpenAI / Groq analyzes build logs and alert context — confidence score, root causes, fix steps |
| **Controlled Rollback** | Select a stable version, confirm, call provider API, full audit trail |
| **Team Invites** | Email via Resend + in-platform banner — dual delivery, 7-day expiry tokens |
| **Real-time Updates** | WebSocket push keeps all connected browsers in sync |
| **GitOps Delivery** | GitHub Actions → GHCR → Kustomize → ArgoCD auto-sync to Kubernetes |
| **Demo Mode** | Fully functional offline with seed data — no backend required |
| **Role-based Access** | viewer / developer / admin enforced in frontend and backend |
| **Auto-Fix (beta)** | Scans repo, generates Dockerfiles, auto-fixes lint errors, opens a PR |

---

## Architecture

### System Overview

```
+-----------------------------------------------+
|  Aether IDP Web Portal                        |
|  React 18  TypeScript  Vite  Tailwind CSS     |
+-------------------+---------------------------+
                    |  REST + WebSocket
+-------------------v---------------------------+
|  FastAPI Backend  (Python 3.11)               |
|  Containerised -- Deployed via ArgoCD + K8s   |
+----+----------------------------------+--------+
     |                                  |
     v                                  v
Supabase                       External Provider APIs
PostgreSQL + Auth              |-- Vercel REST API
RLS  Vault  Storage            |-- Netlify REST API
                               |-- GitHub API v3
                               |-- Grafana HTTP API
                               |-- Datadog API
                               |-- Sentry API
                               +-- OpenAI / Groq LLM
```

### Plugin Data Flow

```
External Provider API / Webhook
            |
            v
    Plugin Adapter (per provider)
            |
            v
    Event Normalizer
            |
            v
    Core IDP Services
  +----+----+------+----------+
  v    v    v      v          v
Dash Alerts Incidents  AI   Rollback
```

### GitOps Delivery Pipeline

```
git push main
    |
    v
GitHub Actions CI
  1. Build Docker image (multi-stage)
  2. Push to GHCR tagged with Git SHA
  3. Update k8s/overlays/production/kustomization.yaml
  4. Commit manifest change
    |
    v
ArgoCD detects manifest change
  -- Syncs new image to Kubernetes cluster
  -- selfHeal corrects any manual drift
  -- 3 envs: idp-dev / idp-staging / idp-production
```

---

## Tech Stack

### Frontend

| | Technology | Version |
|--|-----------|---------|
| UI | React | 18.3 |
| Language | TypeScript | 5.2 |
| Build tool | Vite | 8.2 |
| Styling | Tailwind CSS | 3.4 |
| Charts | Recharts | 2.12 |
| Icons | Lucide React | 0.344 |
| State | React Context API | — |

### Backend

| | Technology |
|--|-----------|
| Framework | FastAPI (Python 3.11) |
| Validation | Pydantic v2 |
| Database | Supabase PostgreSQL |
| Auth | Supabase Auth (JWT) |
| Secrets | Supabase Vault |
| Real-time | FastAPI WebSocket |
| AI | OpenAI GPT-4o-mini / Groq Llama3 |

### Infrastructure

| | Technology |
|--|-----------|
| Containers | Docker (multi-stage build) |
| Orchestration | Kubernetes |
| GitOps | ArgoCD + Kustomize |
| CI/CD | GitHub Actions |
| Registry | GitHub Container Registry |
| Email | Resend |

---

## Getting Started

### Prerequisites

- **Node.js** 18+ (20 LTS recommended)
- **Python** 3.11+
- **Git**
- **Docker** (optional — only for Compose or Kubernetes paths)

### Windows (PowerShell)

```powershell
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.11
winget install Git.Git

git clone https://github.com/Dakshmulundkar/Internal-Developer-Platform.git
cd Internal-Developer-Platform
npm install
npm run setup
```

`npm run setup` creates `backend/venv`, installs Python deps, copies `.env.example` files.

### Linux / macOS

```bash
sudo apt update && sudo apt install -y git python3 python3-venv curl
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

git clone https://github.com/Dakshmulundkar/Internal-Developer-Platform.git
cd Internal-Developer-Platform
npm install
bash scripts/setup.sh
```

### Environment Variables

After setup, fill in `backend/.env`:

```dotenv
# Required
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_KEY=eyJ...
SUPABASE_SERVICE_KEY=eyJ...
FERNET_KEY=...

# CORS
CORS_ORIGINS=http://localhost:5174,http://localhost:5173

# AI (at least one recommended)
GROQ_API_KEY=...
OPENAI_API_KEY=sk-...

# GitHub OAuth
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...

# Public URLs
APP_FRONTEND_URL=http://localhost:5174
APP_BACKEND_URL=http://localhost:8001

# Team invite emails
RESEND_API_KEY=re_...
FROM_EMAIL=noreply@yourdomain.com
```

Full reference: `backend/.env.example`

---

## Running the App

### Demo Mode (no backend)

No database, no Python, no `.env` required.

```bash
npm install
npm run dev
```

Open **http://localhost:5174** — seed data loads automatically. All pages are navigable offline.

**Demo login:** any email + any password of 6+ characters.

### Local Full-Stack

```bash
# Fill backend/.env, then enable API mode:
echo "VITE_USE_API=true" >> .env
npm run dev    # Vite :5174 + FastAPI :8001
```

### Docker Compose

```bash
npm run setup
# fill backend/.env
docker-compose up --build
```

Frontend at `http://localhost:5173` — backend at `http://localhost:8000`.  
Health check: `http://localhost:8000/health`

### Kubernetes + ArgoCD

```bash
docker build -t ghcr.io/dakshmulundkar/idp-backend:latest ./backend
docker push ghcr.io/dakshmulundkar/idp-backend:latest

kubectl create secret generic idp-secrets \
  --from-literal=SUPABASE_URL=... \
  --from-literal=SUPABASE_KEY=... \
  --from-literal=OPENAI_API_KEY=... \
  -n idp-production

kubectl apply -f argocd/ -n argocd
```

ArgoCD auto-syncs on every manifest change pushed by CI.

---

## Database Setup

Run each file **once** in the Supabase SQL editor, in order:

```
backend/supabase_schema.sql
backend/supabase_schema_additions.sql
backend/security_triage_schema.sql
backend/incident_feedback_schema.sql
backend/autofix_schema.sql
```

All tables use Row Level Security (RLS) — users can only read and write their own data.

---

## Pages and Modules

| Page | Description |
|------|-------------|
| **Login** | Email/password, GitHub OAuth, Google OAuth |
| **Dashboard** | Metric cards, deployment chart, incident trend, provider health panel, audit trail |
| **Projects** | Service catalog — clickable cards, 3-dot delete menu, search and filter |
| **Create Project Wizard** | 6-step: metadata → repo → provider → branch → credentials → review |
| **Project Details** | Deployment history, incidents, rollback shortcut, AI analysis, 6-tab layout |
| **Deployments** | Full timeline with status badges, commit info, filtering |
| **Deployment Details** | Build stages, terminal logs, plugin signals, AI root cause, rollback modal |
| **Incidents** | GitGuardian-style list + split detail view (Overview / Locations / Feedback / Activity) |
| **Monitoring** | Unified alert view — Grafana, Datadog, Sentry; filter by severity and source |
| **Rollback and Recovery** | Version selector, confirmation modal, real-time progress, audit log |
| **AI Assistant** | Chat interface, context selector, confidence scores, root cause breakdown |
| **Integrations** | Plugin marketplace — install, configure, test, remove |
| **Plugin Config** | Masked API key, webhook URL, connection test, project scoping |
| **Automation** | IF/WHEN/THEN rules, drag-and-drop reorder, dry-run, execution history |
| **Scheduled Tasks** | CRON jobs with run-now, pause toggles, live scheduler status |
| **Notifications** | Full alert feed, read/unread state, click-through to related resources |
| **Settings** | Provider connections, team management, invite flow, appearance, security |

---

## Plugin System

Each plugin normalizes provider-specific events into a shared internal format:

```
Supported plugins
|-- GitHub       repos, commits, webhooks, PR events
|-- Vercel       deployments, build logs, rollback alias
|-- Netlify      deploys, site health, restore
|-- Grafana      dashboards, alert rules, alert states
|-- Datadog      monitors, events, traces, deployment markers
+-- Sentry       issues, stack traces, releases, environments
```

Credentials are encrypted at rest via Supabase Vault. Plugin failures are isolated — a broken Sentry connection never crashes the core dashboard.

---

## AI Assistant

The assistant receives incident title, error message, build logs, and related alerts, then returns:

```json
{
  "explanation": "Root cause summary in 2-3 sentences",
  "confidence": 91,
  "causes": ["cause 1", "cause 2"],
  "steps": [
    { "title": "Check the TypeScript config", "description": "..." },
    { "title": "You can mark the incident as resolved", "isResolveLink": true }
  ]
}
```

- Uses **Groq Llama3** by default (free tier), falls back to **OpenAI GPT-4o-mini**
- Results cached per incident in the `ai_analyses` table
- Never performs destructive actions — rollback always requires explicit user confirmation

---

## GitOps Pipeline

```
k8s/
|-- base/              Deployment, Service, ConfigMap, Ingress, HPA
+-- overlays/
    |-- dev/           1 replica, namespace idp-dev
    |-- staging/       2 replicas, namespace idp-staging
    +-- production/    3 replicas, namespace idp-production

argocd/
|-- application-dev.yaml
|-- application-staging.yaml
+-- application-production.yaml
```

| Environment | Sync Policy | Replicas |
|-------------|-------------|---------|
| dev | Manual | 1 |
| staging | Auto (prune + selfHeal) | 2 |
| production | Auto (prune + selfHeal) | 3 |

---

## Configuration Reference

| Key | Required | Description |
|-----|----------|-------------|
| `SUPABASE_URL` | Yes | Supabase project URL |
| `SUPABASE_KEY` | Yes | Anon/public key |
| `SUPABASE_SERVICE_KEY` | Yes | Service role key for admin operations |
| `FERNET_KEY` | Yes | Encrypts stored plugin credentials |
| `CORS_ORIGINS` | Yes | Comma-separated allowed frontend origins |
| `GROQ_API_KEY` | Recommended | Primary LLM, free tier |
| `OPENAI_API_KEY` | Recommended | LLM fallback |
| `GITHUB_CLIENT_ID` | Optional | GitHub OAuth app client ID |
| `GITHUB_CLIENT_SECRET` | Optional | GitHub OAuth app secret |
| `APP_FRONTEND_URL` | Optional | OAuth redirects and invite links |
| `APP_BACKEND_URL` | Optional | OAuth redirects |
| `RESEND_API_KEY` | Optional | Team invite emails |
| `FROM_EMAIL` | Optional | Sender address for invite emails |
| `VERCEL_WEBHOOK_SECRET` | Optional | Vercel webhook signature validation |
| `NETLIFY_WEBHOOK_SECRET` | Optional | Netlify webhook signature validation |

---

## Diagnostics

```bash
npm run doctor
```

Checks Node version, port availability (5174 / 8001), `backend/.env` keys, Python venv, and `/health`. Exits non-zero on any failure.

```bash
npm run update
```

Pulls latest code, rebuilds via Docker if available, otherwise refreshes dependencies.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Port 5174 in use | Kill the other Vite instance or stop Docker Desktop |
| Demo data with backend running | `VITE_USE_API` not set in root `.env` — run `npm run doctor` |
| CORS error in browser | Add frontend origin to `CORS_ORIGINS` in `backend/.env` |
| `relation does not exist` | Run all 5 SQL schema files in Supabase SQL editor in order |
| `/health` returns degraded | Check `config_warnings` in the response for missing keys |
| GitHub OAuth wrong redirect | Set `APP_FRONTEND_URL` and `APP_BACKEND_URL` in `backend/.env` |
| Backend import error | Activate venv: `backend\venv\Scripts\activate` (Win) or `source backend/venv/bin/activate` (Linux) |

---

## Roadmap

| Phase | Status |
|-------|--------|
| Phase 1 — Full frontend UI (15 pages, plugin system, dark theme, demo mode) | ✅ Complete |
| Incidents redesign (GitGuardian-style split detail view) | ✅ Complete |
| Phase 2 — FastAPI backend + Supabase auth | ✅ Complete |
| Phase 2 — AI analysis via OpenAI and Groq | ✅ Complete |
| Phase 2 — Live plugin data sync (Grafana, Datadog, Sentry) | ✅ Complete |
| Phase 2 — Team management and RBAC | ✅ Complete |
| Phase 2 — Automation rules and CRON scheduled tasks | ✅ Complete |
| Phase 2 — Postgres full-text search and public share links | ✅ Complete |
| Phase 2 — ArgoCD GitOps and GitHub Actions CI | ✅ Complete |
| Phase 2 — Dashboard widget drag-to-reorder | ✅ Complete |
| Phase 2 — Silent JWT refresh | ✅ Complete |
| Phase 2 — Repo Auto-Fix (scan → PR) | ✅ Complete |
| Light theme and UI polish | ✅ Complete |
| Auth performance (parallel GitHub API calls, background plugin upsert) | ✅ Complete |

---

## Author

**Daksh Mulundkar**  
GitHub: [@Dakshmulundkar](https://github.com/Dakshmulundkar)

> Final-year engineering project — *Design and Implementation of an Internal Developer Platform for Self-Service Delivery and Recovery*