# Front-end build. Runs on the build machine's platform; the output is plain files.
FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /web
RUN corepack enable
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

FROM python:3.12-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
    libglib2.0-0 libgomp1 tini && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
ENV PYTHONUNBUFFERED=1

# Test/lint image: source is mounted at /app at run time.
FROM base AS dev
RUN pip install --no-cache-dir "pytest>=8.3" "pytest-asyncio>=0.24" "ruff>=0.6"

FROM base AS runtime
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
# The container runs with a read-only filesystem; libraries that cache to ~/.cache use /tmp instead.
ENV XDG_CACHE_HOME=/tmp/.cache
LABEL org.opencontainers.image.title="PTZ Vision Proxy" org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.licenses="MIT"
RUN useradd --create-home --uid 10001 appuser
COPY LICENSE ./
COPY app ./app
COPY --from=web /web/dist ./app/web
RUN mkdir -p /data /references /logs && chown -R appuser:appuser /data /references /logs /app
USER appuser
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
