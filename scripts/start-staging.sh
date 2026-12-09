#!/bin/sh
set -eu

# The default production Docker command never runs migrations automatically.
# This entrypoint is only for the isolated staging stack in render.yaml.
if [ "\${TRIAD_DEPLOYMENT_ENV:-}" != "staging" ]; then
  echo "Refusing staging startup: TRIAD_DEPLOYMENT_ENV must be staging" >&2
  exit 1
fi

case "\${TRIAD_SEED_STAGING_CATALOG:-false}" in
  true|false) ;;
  *)
    echo "Refusing staging startup: TRIAD_SEED_STAGING_CATALOG must be true or false" >&2
    exit 1
    ;;
esac

: "\${DATABASE_URL:?Refusing staging startup: DATABASE_URL is required}"

# Prisma migrations require a direct PostgreSQL session for advisory locks.
# Keep the pooled URL for the application, but strip Neon's -pooler hostname
# suffix only for this one migration command.
MIGRATION_DATABASE_URL="$(
  node -e '
    const url = new URL(process.env.DATABASE_URL);
    url.hostname = url.hostname.replace(/-pooler(?=\.)/, "");
    process.stdout.write(url.toString());
  '
)"
DATABASE_URL="$MIGRATION_DATABASE_URL" ./node_modules/.bin/prisma migrate deploy
unset MIGRATION_DATABASE_URL

if [ "\${TRIAD_SEED_STAGING_CATALOG:-false}" = "true" ]; then
  node scripts/seed-staging-catalog.cjs
fi
exec node dist/server.js
