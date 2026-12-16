# Capa 2 de las alertas de ruta sin señal GPS: manda el push de Firebase a los celulares de las rutas que la base
# marcó sin señal (pg_cron «gps-rutas-sin-senal», parche onprem\parches\alertas-gps.sql). Corre cada 5 min.
#   Instalar (como administrador, una vez):  enviar-push.ps1 -Instalar -Cuenta "C:\ruta\descargada\cuenta.json"
#     Copia la cuenta de servicio de Firebase a C:\JRM-OnPrem\secretos (solo el usuario, SYSTEM y Administradores)
#     y registra la tarea «OnPrem Alertas GPS push» (usuario actual S4U, cada 5 min). Después borre el archivo descargado.
#   Probar a mano:  enviar-push.ps1        (envía lo pendiente y muestra el resultado)
#   Quitar:         enviar-push.ps1 -Quitar
param([switch]$Instalar, [string]$Cuenta, [switch]$Quitar)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\lib\docker.ps1"
$OutputEncoding = New-Object Text.UTF8Encoding $false
$tarea = 'OnPrem Alertas GPS push'
$secreto = 'C:\JRM-OnPrem\secretos\firebase-cuenta-servicio.json'
$log = 'C:\JRM-OnPrem\logs\alertas-gps-push.log'

if ($Quitar) {
  Unregister-ScheduledTask -TaskName $tarea -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Tarea «$tarea» quitada (la cuenta de servicio sigue en $secreto)."
  return
}

if ($Instalar) {
  # Sin -Cuenta: reutiliza la cuenta ya guardada (solo vuelve a registrar la tarea)
  if (-not $Cuenta -and (Test-Path $secreto)) { $Cuenta = $secreto }
  if (-not $Cuenta -or -not (Test-Path $Cuenta)) { throw 'Indique -Cuenta con la ruta del JSON de la cuenta de servicio descargado de Firebase.' }
  $j = Get-Content $Cuenta -Raw | ConvertFrom-Json
  if ($j.type -ne 'service_account' -or -not $j.project_id -or -not $j.private_key) { throw 'El archivo no es una cuenta de servicio de Google (type=service_account).' }
  if (-not (Test-Path 'C:\JRM-OnPrem\secretos')) {
    New-Item -ItemType Directory -Force 'C:\JRM-OnPrem\secretos' | Out-Null
    $yo = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    icacls 'C:\JRM-OnPrem\secretos' /inheritance:r /grant:r "${yo}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
  }
  if ((Resolve-Path $Cuenta).Path -ne $secreto) { Copy-Item $Cuenta $secreto -Force }
  Write-Host "1. Cuenta de servicio del proyecto $($j.project_id) guardada en $secreto."
  $accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $disparo = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
  $ajustes = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew -StartWhenAvailable
  # Con el usuario actual (S4U, sin sesión abierta), como el respaldo diario: la distro WSL de Docker es de este usuario
  # y SYSTEM no la ve (con SYSTEM la tarea terminaba con código 1).
  $yo = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $ppal = New-ScheduledTaskPrincipal -UserId $yo -LogonType S4U -RunLevel Highest
  Register-ScheduledTask -TaskName $tarea -Action $accion -Trigger $disparo -Settings $ajustes -Principal $ppal -Force | Out-Null
  Write-Host "2. Tarea «$tarea» registrada (usuario $yo, S4U, cada 5 min)."
  Write-Host "3. Ya puede borrar el archivo descargado: $Cuenta"
  return
}

function Invoke-Psql([string]$sql) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = $sql | docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  if ($code) { throw "psql: $r" }
  ($r | Out-String).Trim()
}
function Write-Log([string]$m) {
  $linea = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"
  Add-Content -Path $log -Value $linea -Encoding UTF8
  Write-Host $linea
}

# Cualquier error queda en el log (la tarea corre sin ventana)
trap { Write-Log "Error: $_"; exit 1 }
if (-not (Test-Path $secreto)) { Write-Log 'Sin cuenta de servicio de Firebase: nada que enviar (instale con -Instalar).'; return }
$pendientes = Invoke-Psql 'select public.gps_alerts_pending_push();'
if (-not $pendientes -or $pendientes -eq '[]') { return }

$prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
$salida = $pendientes | & node "$PSScriptRoot\enviar-push.mjs" $secreto 2>&1
$code = $LASTEXITCODE; $ErrorActionPreference = $prev
if ($code) { Write-Log "Error al enviar: $($salida -join ' ')"; exit 1 }

foreach ($linea in $salida) {
  $t = "$linea".Trim()
  if (-not $t.StartsWith('{')) { continue }
  $r = $t | ConvertFrom-Json
  $res = ([string]$r.result).Replace("'", "''")
  $inv = @($r.invalid | ForEach-Object { "'" + ([string]$_).Replace("'", "''") + "'" }) -join ','
  Invoke-Psql "select public.gps_alert_mark_push($([long]$r.id), '$res', array[$inv]::text[]);" | Out-Null
  Write-Log "alerta $($r.id): $($r.result)"
}
