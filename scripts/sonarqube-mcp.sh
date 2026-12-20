#!/bin/sh
# Starts the SonarQube MCP Server (read-only) for Tirion, over stdio.
# The token comes from Tirion's protected store (set with `tirion mcp secret set sonarqube
# --env SONARQUBE_TOKEN --local`) or, failing that, from SONAR_TOKEN in app/.env (git-ignored).
set -eu
cd "$(dirname "$0")/.."
if [ -z "${SONARQUBE_TOKEN:-}" ] && [ -f app/.env ]; then
  SONARQUBE_TOKEN="$(grep '^SONAR_TOKEN=' app/.env | cut -d= -f2-)"
fi
export SONARQUBE_TOKEN
exec docker run -i --rm --init \
  -e SONARQUBE_TOKEN \
  -e SONARQUBE_ORG=sarcastic-soul \
  -e SONARQUBE_PROJECT_KEY=Sarcastic-Soul_nightshift \
  -e SONARQUBE_READ_ONLY=true \
  sonarsource/sonarqube-mcp
