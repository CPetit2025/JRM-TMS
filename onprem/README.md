# Instalar JRM local en la PC servidor

Arquitectura y plan: [docs/onprem/arquitectura.md](../docs/onprem/arquitectura.md).

## Requisitos (una sola vez, como administrador)

- Windows 10/11 Pro o Windows Server, 16 GB de RAM o más, 100 GB libres en disco, IP fija en la red.
- WSL2: `wsl --install` y reiniciar.
- Docker Desktop (con WSL2), Git y Node.js 24.
- Esta rama clonada: `git clone -b onprem/base https://github.com/CPetit2025/JRM-TMS C:\JRM\app`

## Pasos

```powershell
cd C:\JRM\app
powershell -ExecutionPolicy Bypass -File onprem\instalar.ps1 -Servidor NOMBRE-O-IP-DEL-SERVIDOR
powershell -ExecutionPolicy Bypass -File onprem\copiar-produccion.ps1
powershell -ExecutionPolicy Bypass -File onprem\respaldo-diario.ps1 -Destino \\NAS\respaldos\jrm -Registrar
```

1. `instalar.ps1` descarga los archivos oficiales de Supabase autoalojado en `C:\JRM\supabase`, genera claves
   propias, levanta los contenedores, compila la app y la deja arrancando sola con Windows (puerto 3000).
2. `copiar-produccion.ps1` pide la cadena de conexión de la base en la nube y copia esquema, datos y usuarios
   **solo en lectura**. Reemplaza la base local entera; no toca la nube.
3. `respaldo-diario.ps1 -Registrar` programa un respaldo a las 02:00 hacia otra máquina.

Las demás PC entran por `http://NOMBRE-O-IP-DEL-SERVIDOR:3000` con su usuario de siempre.

## Restaurar un respaldo

```powershell
docker cp \\NAS\respaldos\jrm\jrm-tms-AAAAMMDD-HHMM.dump supabase-db:/tmp/r.dump
docker exec supabase-db pg_restore -U postgres -d postgres --clean --if-exists /tmp/r.dump
```

## Problemas comunes

- `docker compose` falla: `cd C:\JRM\supabase; docker compose -p jrm-tms logs --tail 50`.
- La app no abre: revisar `C:\JRM\app.log` y la tarea «JRM App» en el Programador de tareas.
- Errores al copiar: el script lista los primeros; los de «already exists» son esperables.
