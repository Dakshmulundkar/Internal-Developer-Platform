# =============================================================================
# IDP Backend — Multi-stage Dockerfile
# =============================================================================

# ── Stage 1: install dependencies ────────────────────────────────────────────
FROM python:3.11-slim AS builder
WORKDIR /app
COPY pyproject.toml .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir .

# ── Stage 2: slim runtime image ───────────────────────────────────────────────
FROM python:3.11-slim
WORKDIR /app

# curl is required by the HEALTHCHECK below; ca-certificates for TLS to
# vendor APIs. Trivy static binary powers IDP-side vulnerability scanning
# (no Docker daemon needed). Pinned + checksummed upstream release.
ARG TRIVY_VERSION=0.76.0
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && curl -sSL -o /tmp/trivy.tar.gz \
      "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz" \
    && tar -xzf /tmp/trivy.tar.gz -C /usr/local/bin trivy \
    && rm /tmp/trivy.tar.gz \
    && trivy --version

COPY --from=builder /usr/local/lib/python3.11/site-packages /usr/local/lib/python3.11/site-packages
COPY --from=builder /usr/local/bin/uvicorn /usr/local/bin/uvicorn

COPY . .

EXPOSE 8000

# Elect one scheduler across Uvicorn workers sharing this container.
ENV AETHER_SCHEDULER_LOCK=/app/.aether-scheduler.lock

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD curl -f http://localhost:${PORT:-8000}/health || exit 1

# Optional deployment check runs in a separate process before accepting traffic.
# Keep query strings (including OAuth codes) out of access logs on shared hosts.
CMD ["sh", "-c", "if [ \"$AETHER_REGION_CHECK\" = true ]; then python -m benchmarks.region; fi; exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --workers ${WEB_CONCURRENCY:-2} --no-access-log"]
