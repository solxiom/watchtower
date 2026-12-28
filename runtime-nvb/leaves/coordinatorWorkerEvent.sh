#!/usr/bin/env bash
# Audited compatibility leaf: the CLI owns argument validation and durability.
set -euo pipefail
exec wt worker event append "$@"
