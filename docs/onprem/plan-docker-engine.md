# Plan 2.a: Docker Engine dentro de WSL, arrancado al encender (sin iniciar sesión)

Estado: borrador para revisión (7-dic-2026 18:35). Servidor: CHI-DES-004, Windows 11 Pro 26300, WSL 3.0.5,
Docker Desktop 4.102 (hoy corre Supabase TMS: proyecto compose `jrm-tms`, 11 contenedores, `C:\JRM-OnPrem\supabase`).

## Problema

Docker Desktop solo arranca al iniciar sesión. Los robots del ERP (tareas `JRM*`, usuario `tms`, LogonType Password)
corren sin sesión; JRM local debe hacer lo mismo. Además Docker Desktop requiere licencia de pago en empresas grandes.

## Diseño

1. Distro propia: `wsl --install Ubuntu-24.04 --name OnPremDocker --location C:\JRM-OnPrem\wsl\OnPremDocker --no-launch`.
   Usuario por defecto root. `/etc/wsl.conf`: `[boot] systemd=true`, `[automount] options="metadata"`,
   `[interop] appendWindowsPath=false`.
2. Docker CE + plugin compose desde el repositorio oficial apt de Docker (download.docker.com), `systemctl enable docker`.
   La API de Docker solo por socket unix dentro de la distro (sin TCP 2375).
3. Red: `.wslconfig` con `networkingMode=mirrored` para que los puertos publicados por los contenedores (3000 no: la
   app sigue en Windows; 8000 Supabase) se vean en la IP de la PC y desde la red. Firewall de Hyper-V para WSL:
   permitir entrada solo en 8000 desde la red interna (`Set-NetFirewallHyperVVMSetting` / reglas HyperV).
   Postgres (5432/6543) y Studio: solo 127.0.0.1 (se cambia el `ports:` del compose a `127.0.0.1:...`).
4. Arranque: tarea `OnPrem Docker` (AtStartup, usuario `tms`, LogonType S4U = sin guardar contraseña, sin límite de
   tiempo, reinicio si falla) que ejecuta `wsl.exe -d OnPremDocker -u root -- /usr/local/sbin/onprem-arranque`:
   espera a que docker esté activo, `docker compose -p jrm-tms up -d` y queda en `sleep infinity` para que WSL no apague
   la VM por inactividad. Si S4U no sirve para WSL, alternativa: LogonType Password (el usuario escribe la contraseña
   de `tms` en una ventana Read-Host al registrar la tarea).
5. CLI desde Windows: los scripts (`instalar.ps1`, `copiar-produccion.ps1`, `respaldo-diario.ps1`) llaman a una función
   `Invoke-OnPremDocker` = `wsl.exe -d OnPremDocker -u root -- docker @args`; las rutas de Windows se traducen a
   `/mnt/c/...`. Así no depende de Docker Desktop.
6. Migración de datos: con la copia TMS ya restaurada en Docker Desktop, `pg_dumpall`/`pg_dump -Fc` del contenedor viejo
   → restaurar en el nuevo (o repetir `copiar-produccion.ps1`). Copiar `C:\JRM-OnPrem\supabase` (mismo `.env`, mismas
   claves, así la app no cambia). Volúmenes de Storage: `docker cp` / tar.
7. Retiro de Docker Desktop: desactivar su arranque automático y detener su stack; desinstalarlo solo cuando el nuevo
   motor pase la prueba de apagar y encender. Docker Desktop y el motor nuevo NO corren a la vez con los mismos puertos.
8. Memoria: todas las distros comparten la VM de WSL, limitada a 6 GB en `.wslconfig`. Medir RAM libre con Docker
   Desktop (hoy) y con el motor nuevo.

## Orden y reversa

| Paso | Cómo se verifica | Cómo se deshace |
|---|---|---|
| Instalar distro + docker-ce | `docker run hello-world` dentro de la distro | `wsl --unregister OnPremDocker` |
| Probar S4U con una tarea de prueba que escribe `wsl -l -v` a un archivo | archivo escrito con la sesión cerrada (o `Start-ScheduledTask`) | borrar la tarea de prueba |
| `networkingMode=mirrored` | `wsl --shutdown`; Docker Desktop sigue funcionando; 8000 responde desde la IP | quitar la línea, `wsl --shutdown` |
| Migrar stack | conteos de tablas/usuarios iguales | volver a levantar en Docker Desktop (no se borra nada hasta el final) |
| Tarea `OnPrem Docker` + reinicio (minuto :10-:50, sin `JRM*` Running) | tras reinicio sin sesión: 8000 y 3000 responden desde otra PC | desactivar la tarea, reactivar Docker Desktop |

Cada paso con foto de robots antes y después (`C:\JRM-OnPrem\tools\foto-robots.ps1`).
