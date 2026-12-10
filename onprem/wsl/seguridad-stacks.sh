#!/bin/sh
# Fase 2.h: Studio solo en 127.0.0.1:3010 y la ruta «/» del gateway en DENY, en los stacks de /srv. Idempotente.
#   wsl -d OnPremDocker -u root -- sh /mnt/c/JRM-OnPrem/app/onprem/wsl/seguridad-stacks.sh
set -e
APP=/mnt/c/JRM-OnPrem/app/onprem
cp "$APP/supabase/docker-compose.override.yml" /srv/jrm-tms/docker-compose.override.yml
for s in jrm-tms jrm-wms; do
  f=/srv/$s/volumes/api/envoy/lds.template.yaml
  [ -f "$f" ] || continue
  [ -f "$f.antes-2h" ] || cp "$f" "$f.antes-2h"
  python3 "$APP/wsl/bloquear-studio.py" "$f"
done
docker restart supabase-envoy >/dev/null
docker ps --format '{{.Names}}' | grep -qx wms-envoy && docker restart wms-envoy >/dev/null
cd /srv/jrm-tms && docker compose -p jrm-tms up -d studio 2>&1 | tail -2
echo SEGURIDAD_STACKS_OK
