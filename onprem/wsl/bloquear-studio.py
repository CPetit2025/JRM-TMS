# Cierra la ruta «/» (Studio) del gateway Envoy de Supabase: pasa su regla RBAC por ruta de ALLOW a DENY.
# Studio queda solo en 127.0.0.1:3010 (docker-compose.override.yml). Idempotente. Uso:
#   python3 bloquear-studio.py /srv/jrm-tms/volumes/api/envoy/lds.template.yaml
import sys

ruta = sys.argv[1]
txt = open(ruta, encoding="utf-8").read()
if "deny_studio_onprem" in txt:
    print("ya estaba cerrado:", ruta)
    sys.exit(0)

inicio = txt.find("                      - match:\n                          prefix: /\n                        route:\n                          cluster: studio\n")
fin = txt.find("              http_filters:", inicio)
if inicio < 0 or fin < 0:
    sys.exit("no se encontró la ruta «/» de Studio en " + ruta + " (¿cambió la plantilla oficial?)")
bloque = txt[inicio:fin]
viejo = "                                action: ALLOW\n                                policies:\n                                  allow_all:\n"
if bloque.count(viejo) != 1:
    sys.exit("la regla RBAC de la ruta «/» no tiene la forma esperada en " + ruta)
nuevo = ("                                # JRM on-prem: Studio no se publica a la red (solo 127.0.0.1:3010).\n"
         "                                action: DENY\n                                policies:\n                                  deny_studio_onprem:\n")
open(ruta, "w", encoding="utf-8").write(txt[:inicio] + bloque.replace(viejo, nuevo) + txt[fin:])
print("cerrado:", ruta)
