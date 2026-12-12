#!/usr/bin/env bash
# CH094: pasa producción de Chaggu (xertiflow-fidel-pruebas, compose chaggu-new) a la cuenta AWS
# de cesar (675413681670): llave del usuario IAM chaggu-server, bucket nuevo y videollamadas prendidas.
# Lee KEY_ID y KEY_SECRET por stdin (dos líneas) para que no queden en argv ni en el historial:
#   scp infra/cambiar-aws-a-cesar.sh xertiflow-fidel-pruebas:/tmp/
#   ssh xertiflow-fidel-pruebas 'bash /tmp/cambiar-aws-a-cesar.sh' < archivo-con-id-y-secreto
set -euo pipefail
cd /home/fidel/chaggu-stage
ENV=shared/api.env
NEW_BUCKET=chaggu-prod-675413681670-us-east-1

read -r KEY_ID
read -r KEY_SECRET
[[ $KEY_ID == AKIAZ2QOK4YD* && ${#KEY_SECRET} -eq 40 ]] || { echo "llave inválida o de otra cuenta"; exit 1; }

cp -p "$ENV" "$ENV.before-aws-cesar-$(date +%Y%m%d)"
set_var() { # reemplaza o agrega NOMBRE=VALOR
  local tmp; tmp=$(mktemp)
  awk -v k="$1" -v v="$2" 'BEGIN{d=0} index($0,k"=")==1{print k"="v; d=1; next} {print} END{if(!d) print k"="v}' "$ENV" > "$tmp"
  cat "$tmp" > "$ENV"; rm -f "$tmp"
}
set_var AWS_ACCESS_KEY_ID "$KEY_ID"
set_var AWS_SECRET_ACCESS_KEY "$KEY_SECRET"
set_var S3_BUCKET "$NEW_BUCKET"
set_var S3_REGION us-east-1
set_var CALLS_ENABLED true
set_var CHIME_CONTROL_REGION us-east-1
set_var CHIME_MEDIA_REGION us-east-1

docker compose -p chaggu-new -f compose.yml -f wa-alias-override-20261127.yml up -d --force-recreate api worker wa
echo "env actualizado; respaldo en $ENV.before-aws-cesar-$(date +%Y%m%d)"
