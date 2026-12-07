# Instalar JRM local en la PC servidor

Arquitectura y plan: [docs/onprem/arquitectura.md](../docs/onprem/arquitectura.md). Contexto completo para nuevas sesiones: [docs/onprem/contexto.md](../docs/onprem/contexto.md).

## Servidor elegido: CHI-DES-004 (10.30.100.13), la misma PC de los robots del ERP

Los robots (tareas `JRM*`, archivos en `%LOCALAPPDATA%\JRM-TMS`) son producción y no se tocan. Esta instalación
vive aparte: carpeta `C:\JRM-OnPrem`, tareas `OnPrem*`, puertos 3000 y 8000. Orden seguro:

1. **Diagnóstico (solo lectura, en cualquier momento):**
   `powershell -ExecutionPolicy Bypass -File onprem\diagnostico.ps1`. Revisar RAM libre, virtualización,
   puertos libres y el horario de los robots (columna `próximo`). Enviar el archivo que deja en el Escritorio.
2. **Ventana de mantenimiento** fuera del horario de carga del ERP (p. ej. sábado tarde): `wsl --install`,
   Docker Desktop y el **reinicio** que piden. Los robots se pierden como mucho una corrida; al volver, revisar que
   `JRM-TMS carga ERP` muestre `Ready` y un último resultado `0` (la alarma `vigilancia-robot-erp` avisa si no).
3. **Limitar la memoria de Docker** para que no compita con los robots: crear `%UserProfile%\.wslconfig` con
   `[wsl2]` y `memory=6GB` en dos líneas, y reiniciar WSL (`wsl --shutdown`).
4. `instalar.ps1`: espera a que ningún robot esté corriendo y al final confirma «Robots del ERP: sin cambios».

Limitación conocida: Docker Desktop arranca al iniciar sesión, no al encender el equipo (los robots sí corren sin
sesión). Para la prueba basta con dejar la sesión abierta; para el paso definitivo se cambia a Docker Engine dentro
de WSL, arrancado por una tarea al encender.

## Requisitos (una sola vez, como administrador)

- Windows 10/11 Pro o Windows Server, 16 GB de RAM o más, 100 GB libres en disco, IP fija en la red.
- WSL2: `wsl --install` y reiniciar.
- Docker Desktop (con WSL2), Git y Node.js 24.
- Esta rama clonada: `git clone -b onprem/base https://github.com/CPetit2025/JRM-TMS C:\JRM-OnPrem\app`

## Pasos

```powershell
cd C:\JRM-OnPrem\app
powershell -ExecutionPolicy Bypass -File onprem\instalar.ps1 -Servidor NOMBRE-O-IP-DEL-SERVIDOR
powershell -ExecutionPolicy Bypass -File onprem\copiar-produccion.ps1
powershell -ExecutionPolicy Bypass -File onprem\respaldo-diario.ps1 -Destino \\NAS\respaldos\jrm -Registrar
```

1. `instalar.ps1` descarga los archivos oficiales de Supabase autoalojado en `C:\JRM-OnPrem\supabase`, genera claves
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

- `docker compose` falla: `cd C:\JRM-OnPrem\supabase; docker compose -p jrm-tms logs --tail 50`.
- La app no abre: revisar `C:\JRM-OnPrem\app.log` y la tarea «OnPrem App» en el Programador de tareas.
- Errores al copiar: el script lista los primeros; los de «already exists» son esperables.
