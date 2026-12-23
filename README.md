<h1 align="center">
  <img src="./docs/images/aether.svg" width="100%" alt="Aether IDP">
</h1>

<p align="center">
  <strong>An internal developer platform for tracking deployments, investigating incidents, and rolling back releases.</strong>
</p>

<p align="center">
  <a href="https://aetheridp.onrender.com"><strong>Open Aether ↗</strong></a> &nbsp; · &nbsp;
  <a href="#product-tour">Product tour</a> &nbsp; · &nbsp;
  <a href="#architecture">Architecture</a> &nbsp; · &nbsp;
  <a href="#development">Development</a> &nbsp; · &nbsp;
  <a href="https://aether-idp-api-sg-b4a4d1.onrender.com/docs">API reference</a>
</p>

![Aether dashboard showing deployment activity over 30 days, two open incidents, and recent releases](./docs/images/dashboard.png)

Aether brings release history, monitoring alerts, and recovery tools into one workspace. Your applications keep running on Vercel or Netlify. Aether connects to those providers so you can trace a failure back to a project, branch, and commit.

**[Try the hosted app](https://aetheridp.onrender.com)** with GitHub or email and password. Both the web app and API run on Render. You can use them without installing anything.

## Product tour

The screenshots show the app with sample data. Follow **Checkout API** through a failed release to see how the views fit together.

### 1. Find the affected service

Open **Projects** and look for the red mark at the end of the recent builds row. Checkout API failed on its production branch, while Web Console and Documentation are healthy. Select a build to open its deployment details.

![Projects showing a failed Checkout API build between two healthy services](./docs/images/projects.png)

### 2. Trace the build to a commit

In **Pipelines**, search for `Checkout API` or filter by failed builds. Expand release `v2.6.49` to inspect its stages. Compare the commit message and build logs with the last successful run.

![Pipeline activity, running jobs, and build history with the failed Checkout API release](./docs/images/pipelines.png)

### 3. Check the impact

In **Monitoring**, select the alert for Checkout API. Here the build stopped while installing dependencies. Check which version is serving traffic before deciding whether to roll back. A failed build can leave the previous release running.

![Monitoring with a Datadog alert selected and the Checkout API failure details visible](./docs/images/monitoring.png)

### 4. Choose a recovery action

- **If the previous release is healthy**, fix the build and rerun the pipeline.
- **If a deployed release is causing errors**, open **Rollback & Recovery**, choose the affected project, and review the last known good deployment before confirming.
- **If teammates are investigating**, record the findings in **Incidents**. Use the timeline, comments, and resolution notes to keep the response in one place.

<details>
<summary><strong>Explore integrations and automation</strong></summary>

Start in **Integrations**. Choose a provider, review its requested permissions, and configure the connection. Available actions depend on the provider and the credentials you supply.

![Integration catalog with source control providers, supported actions, and requested permissions](./docs/images/integrations.png)

| Task | Where to start |
| --- | --- |
| Link repositories and deployment history | GitHub, Vercel, and Netlify integrations |
| Investigate errors and alerts | Monitoring and Sentry issues |
| Summarize logs or ask about a failure | AI Assistant with a configured model provider |
| Respond to an event | Event rules under Scheduled Tasks |
| Run recurring checks or reports | Scheduled Tasks with the scheduler enabled |
| Invite teammates and manage project access | Settings and project membership |

</details>

## Architecture

```mermaid
flowchart LR
    UI["React + TypeScript"] <-->|HTTPS and WebSockets| API["FastAPI"]
    API <--> DB["Supabase Auth + Postgres"]
    API <-->|Provider APIs and webhooks| Deploy["GitHub · Vercel · Netlify"]
    Observe["Grafana · Datadog · Sentry"] -->|Alerts and issues| API
    API -.-> AI["Optional AI providers"]
```

The [frontend](./src/) loads the workspace during sign-in. Sidebar navigation then reuses code already in the browser. The [request cache](./src/services/readCache.ts) lets components share a pending request for the same data.

One authenticated request to [`GET /api/dashboard`](./backend/routers/dashboard.py) fetches eight lists concurrently. If one query fails, the API still returns the other results.

| Layer | Implementation |
| --- | --- |
| Web | React, TypeScript, Vite, Tailwind CSS, Recharts |
| API | Python, FastAPI, Pydantic, WebSockets |
| Data and identity | Supabase Postgres and Auth |
| Hosting | Render static site and a Python web service in Singapore |

## Development

Use these instructions to run your own copy. Sign in to the [hosted app](https://aetheridp.onrender.com) if you just want to explore Aether.

### Get the code

Install Git, Node.js 22.12+ with npm, and Python 3.11 or newer with virtual environment support.

```sh
git clone --branch codex/render-singapore --single-branch https://github.com/Dakshmulundkar/Internal-Developer-Platform.git
cd Internal-Developer-Platform
```

Run the setup command for your operating system. It installs dependencies, creates `backend/venv`, and copies missing environment templates.

| Platform | Command |
| --- | --- |
| Windows PowerShell | `npm run setup` |
| macOS or Linux | `bash scripts/setup.sh` |

### Configure a development project

Use a separate Supabase project for development. In a **new, empty project**, run these scripts in the SQL editor in order.

1. [Core schema](./backend/supabase_schema.sql)
2. [Comments, teams, sharing, and search](./backend/supabase_schema_additions.sql)
3. [Security triage](./backend/security_triage_schema.sql)
4. [Incident feedback](./backend/incident_feedback_schema.sql)
5. [Repository auto-fix](./backend/autofix_schema.sql)

In the root `.env` ([template](./.env.example)), set `VITE_USE_API=true` and leave `VITE_API_URL` empty to use the Vite proxy. Set `VITE_WS_URL=ws://localhost:8001` for local WebSocket traffic.

In `backend/.env` ([template](./backend/.env.example)), fill in the following values. Keep credentials in the backend environment. Variables prefixed with `VITE_` are visible to the browser.

| Variable | Development value |
| --- | --- |
| `SUPABASE_URL` | Your development project's URL |
| `SUPABASE_KEY` | Supabase anon key |
| `SUPABASE_SERVICE_KEY` | Server-side service role key |
| `FERNET_KEY` | A dedicated encryption key for stored integration credentials |
| `APP_FRONTEND_URL` | `http://localhost:5174` |
| `APP_BACKEND_URL` | `http://localhost:8001` |
| `CORS_ORIGINS` | `http://localhost:5174` |

<details>
<summary><strong>Generate a key and configure optional services</strong></summary>

With the backend virtual environment activated, generate a Fernet key once for your development environment. Keep the same key across restarts so existing credentials remain readable.

```sh
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

| Feature | Backend settings |
| --- | --- |
| GitHub sign-in | Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Register `http://localhost:8001/auth/github/callback` for local development. |
| AI assistance | Configure `GROQ_API_KEY` or `OPENAI_API_KEY`. |
| Invitation emails | Configure `RESEND_API_KEY` and `FROM_EMAIL`. |
| Webhooks | Set the matching provider secret in the [backend environment template](./backend/.env.example). |

</details>

### Start and verify

```sh
npm run dev
```

Open the [local workspace](http://localhost:5174), [API reference](http://localhost:8001/docs), or [health endpoint](http://localhost:8001/health). Sign-in requires the API and a configured Supabase project.

| Command | Purpose |
| --- | --- |
| `npm run doctor` | Check dependencies, environment settings, ports, and API health |
| `npm test` | Run the frontend tests |
| `npx tsc -p tsconfig.app.json --noEmit` | Type-check the application |
| `npm run build` | Build the web app into `dist/` |

<details>
<summary><strong>Deployment and troubleshooting</strong></summary>

- **Render** · The [service configuration](./render.yaml) describes the backend. Build the static site with `npm ci && npm run build` and publish `dist/`. Set `VITE_API_URL` to your public API origin and `VITE_WS_URL` to its `wss://` equivalent. Set the backend URLs and allowed origins to match your deployment.
- **Docker Compose** · Review the [Compose configuration](./docker-compose.yml) and adjust the local URLs for its ports. Run `docker compose up --build` with Docker installed. The frontend uses port 5173 and the API uses port 8000.
- **GitOps** · The [backend image workflow](./.github/workflows/build-push.yml) runs on backend changes to `main`. The Render deployment on this branch is separate.
- **Login fails** · Check API health and the Supabase settings. After changing a Vite variable, restart the development server or rebuild the static site.
- **A table is missing** · Check the schema scripts applied to your development database. Review the missing migration before running it against an existing project.
- **An OAuth callback fails** · Verify that the provider's registered callback matches the backend URL, port, and callback path exactly.

</details>

## About

Built by [Daksh Mulundkar](https://github.com/Dakshmulundkar) as a final-year engineering project, *Design and Implementation of an Internal Developer Platform for Self-Service Delivery and Recovery*.

[Open Aether](https://aetheridp.onrender.com) · [Roadmap](./ROADMAP.md)
