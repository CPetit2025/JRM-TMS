# Instala en esta PC los dos robots (carga del ERP al TMS/WMS e ingresos WMS para etiquetas) leyendo el ERP por SQL,
# sin Excel. Necesita Node.js LTS y la carpeta wms-auto (rama feature/warehouse-wms-portal) junto a erp-auto.
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\erp-auto\instalar-pc.ps1
# Pide tres cuentas en ventanas de Windows (quedan cifradas para este usuario en este equipo): ERP (FLEXLINE), TMS y WMS.
$ErrorActionPreference = 'Stop'
$wms = Join-Path (Split-Path $PSScriptRoot) 'wms-auto'
if (-not (Test-Path (Join-Path $wms 'ejecutar.ps1'))) { throw "Falta la carpeta $wms (robot de ingresos WMS)" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Instale Node.js LTS (winget install OpenJS.NodeJS.LTS), cierre y vuelva a abrir PowerShell.' }

$base = Join-Path $env:LOCALAPPDATA 'JRM-TMS'
$credSql = Join-Path $base 'flexline.xml'
New-Item -ItemType Directory -Force $base | Out-Null
if (-not (Test-Path $credSql)) {
  $c = Get-Credential -UserName ReportesDespachoFlex -Message 'Cuenta de solo lectura del ERP (FLEXLINE)'
  if (-not $c) { throw 'Instalación cancelada: falta la cuenta del ERP.' }
  $c | Export-Clixml $credSql
}

# Primero el del ERP: su erp-sql.mjs (y sus dependencias) lo usa también el robot WMS
& (Join-Path $PSScriptRoot 'ejecutar.ps1') -Instalar
& (Join-Path $PSScriptRoot 'ejecutar.ps1') -InstalarSolicitudes -SupabaseUrl 'https://eojfsbogysifxrlrnjvx.supabase.co' `
  -SupabaseAnon 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVvamZzYm9neXNpZnhybHJuanZ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc4MzIyMTEsImV4cCI6MjEwMzQwODIxMX0.J4qKrthXQzgJDbbv2TUMyqUm3c079aveVkQoo8ey3RM'
& (Join-Path $wms 'ejecutar.ps1') -Instalar -SupabaseUrl 'https://glecgvomkaqmkfkhtxhi.supabase.co' `
  -SupabaseAnon 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdsZWNndm9ta2FxbWtma2h0eGhpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQwMjg3NjYsImV4cCI6MjEwOTYwNDc2Nn0.DKdTUC8UFRGekPE7g4BngDy6YqRBLdI1W5SwsR0TDX8'

# El robot de ingresos corre cada 5 minutos día y noche: la PC no debe suspenderse (el 04-12-2026 CHI-DES-004 dejó de
# cargar el WMS de 19:52 a 07:55) y las tareas despiertan la PC y corren aunque esté con batería.
# WakeToRun solo despierta la PC si el plan de energía permite temporizadores de reactivación (corriente y batería)
$energia = @(
  @('/change', 'standby-timeout-ac', '0'), @('/change', 'hibernate-timeout-ac', '0'),
  @('/setacvalueindex', 'SCHEME_CURRENT', 'SUB_SLEEP', 'RTCWAKE', '1'),
  @('/setdcvalueindex', 'SCHEME_CURRENT', 'SUB_SLEEP', 'RTCWAKE', '1'), @('/setactive', 'SCHEME_CURRENT'))
# Con Stop, lo que powercfg escribe en stderr (política o permisos) cortaría la instalación antes del aviso
$ErrorActionPreference = 'Continue'
$fallas = @($energia | Where-Object { powercfg @_ 2>&1 | Out-Null; $LASTEXITCODE -ne 0 })
$ErrorActionPreference = 'Stop'
if ($fallas.Count) { Write-Output 'AVISO No se pudo configurar la energía: ponga la suspensión en «Nunca» y permita los temporizadores de reactivación en Opciones de energía.' }
# Las tareas corren aunque nadie haya iniciado sesión: el 04-12 y el 06-12-2026 Windows Update reinició CHI-DES-004 de
# noche y no hubo cargas hasta que alguien entró. Sin Excel ya no necesitan la sesión abierta; con la contraseña guardada
# en la tarea el perfil se carga completo y las cuentas cifradas (DPAPI) se siguen leyendo.
$win = Get-Credential -UserName "$env:USERDOMAIN\$env:USERNAME" -Message 'Contraseña de Windows de este usuario: los robots corren aunque la sesión esté cerrada'
if (-not $win) { throw 'Instalación cancelada: falta la contraseña de Windows de este usuario.' }
$clave = $win.GetNetworkCredential().Password
# @(): primero la lista completa; volver a registrar una tarea mientras se recorre la lista cortaba el recorrido en la
# primera (el 07-12-2026 en CHI-DES-004 solo quedó sin sesión la tarea del WMS)
@(Get-ScheduledTask -TaskName 'JRM*') | ForEach-Object {
  $t = $_; $s = $t.Settings
  $s.WakeToRun = $true; $s.DisallowStartIfOnBatteries = $false; $s.StopIfGoingOnBatteries = $false
  # Si la tarea no logra arrancar se reintenta 3 veces cada 5 minutos (las fallas de la carga las reintenta ejecutar.ps1)
  $s.RestartCount = 3; $s.RestartInterval = 'PT5M'
  try { Register-ScheduledTask -TaskName $t.TaskName -TaskPath $t.TaskPath -Action $t.Actions -Trigger $t.Triggers -Settings $s -User $win.UserName -Password $clave -Force | Out-Null }
  catch { throw "No se pudo programar «$($t.TaskName)» sin sesión: revise la contraseña de Windows o pida a Sistemas el derecho «Iniciar sesión como proceso por lotes» para $($win.UserName). $($_.Exception.Message)" }
}

# Prueba real sin sesión: la misma cuenta, en segundo plano como lo hará de noche, solo revisando (no carga nada)
$prueba = 'JRM-prueba-sin-sesion'
$accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$base\erp-auto\ejecutar.ps1`" -Revisar"
Register-ScheduledTask -TaskName $prueba -Action $accion -User $win.UserName -Password $clave -Force | Out-Null
Start-ScheduledTask -TaskName $prueba
$fin = (Get-Date).AddMinutes(15)
do { Start-Sleep 10 } while ((Get-ScheduledTask -TaskName $prueba).State -eq 'Running' -and (Get-Date) -lt $fin)
$resultado = (Get-ScheduledTaskInfo -TaskName $prueba).LastTaskResult
Unregister-ScheduledTask -TaskName $prueba -Confirm:$false
if ($resultado) { throw "La prueba sin sesión terminó con código ${resultado}: revise el último log en $base\erp-auto\logs" }
Write-Output 'OK Los robots corren sin sesión abierta: siguen cargando después de un reinicio de Windows.'

Write-Output 'Prueba sin cargar nada (lee el ERP y revisa el TMS y el WMS):'
& (Join-Path $base 'erp-auto\ejecutar.ps1') -Revisar
& (Join-Path $base 'wms-auto\ejecutar.ps1') -Revisar
