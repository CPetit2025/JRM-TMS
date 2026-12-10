# Integración TMS ⇄ WMS locales (picking, auditoría y Packing List). Idempotente; pide administrador.
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\integracion-local.ps1
# 1. Clave de integración propia del servidor: si wms-app\.env.local no tiene TMS_INTEGRATION_KEY, la genera allí
#    (fuera de git). La copia trae el hash de la nube; aquí se reemplaza por el de la clave local en las dos bases
#    LOCALES (TMS integration_keys 'wms', WMS wh_tms_sync_state). Tras cada copiar-produccion.ps1, volver a ejecutar.
# 2. Tarea «OnPrem Sincronizacion WMS-TMS» (SYSTEM, cada 5 min) que llama GET /api/wms/tms-cron con CRON_SECRET,
#    igual que el Vercel Cron de la nube. Sin informes por 15 min el TMS bloquea la salida («Sin respuesta del WMS»).
# 3. Reinicia «OnPrem WMS App» para que lea la clave. No toca las tareas JRM*: las compara antes y después.
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Esta ventana no es de administrador: se abrirá otra como administrador (acepte el aviso de Windows).' -ForegroundColor Yellow
  Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  exit 0
}
$log = 'C:\JRM-OnPrem\logs\integracion-local.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  . "$PSScriptRoot\lib\docker.ps1"
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar integracion-antes | Select-Object -First 1
  $envFile = 'C:\JRM-OnPrem\wms-app\.env.local'
  $lineas = [IO.File]::ReadAllLines($envFile)
  $clave = ($lineas | Where-Object { $_ -like 'TMS_INTEGRATION_KEY=*' } | Select-Object -First 1) -replace '^TMS_INTEGRATION_KEY=', ''
  if ($clave.Length -lt 32) {
    $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    $clave = -join ($b | ForEach-Object { $_.ToString('x2') })
    $lineas = @($lineas | Where-Object { $_ -notlike 'TMS_INTEGRATION_KEY=*' }) + "TMS_INTEGRATION_KEY=$clave"
    [IO.File]::WriteAllLines($envFile, $lineas, (New-Object Text.UTF8Encoding $false))
    Write-Host '1. Clave de integración local generada en wms-app\.env.local.'
  } else { Write-Host '1. Clave de integración local ya existía.' }
  if (-not ($lineas | Where-Object { $_ -match '^CRON_SECRET=.{16,}' })) { throw 'Falta CRON_SECRET en wms-app\.env.local' }
  $hash = -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($clave)) | ForEach-Object { $_.ToString('x2') })

  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r1 = "insert into public.integration_keys(name, key_hash) values ('wms', '$hash') on conflict (name) do update set key_hash = excluded.key_hash; select 'TMS '||count(*) from public.integration_keys where name='wms' and key_hash='$hash';" |
    docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
  $r2 = "update public.wh_tms_sync_state set key_hash = '$hash' where id = 1; select 'WMS '||count(*) from public.wh_tms_sync_state where id=1 and key_hash='$hash';" |
    docker exec -i wms-db psql -U supabase_admin -p 5433 -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
  $ErrorActionPreference = $prev
  if ("$r1" -notmatch 'TMS 1' -or "$r2" -notmatch 'WMS 1') { throw "No se pudo guardar el hash: $r1 / $r2" }
  Write-Host '   Hash de la clave guardado en las bases locales TMS y WMS.'

  $accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"C:\JRM-OnPrem\app\onprem\sincronizar-wms-tms.ps1`""
  $disparo = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
  $ajustes = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew -StartWhenAvailable
  Register-ScheduledTask -TaskName 'OnPrem Sincronizacion WMS-TMS' -Action $accion -Trigger $disparo -Settings $ajustes -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
  Write-Host '2. Tarea «OnPrem Sincronizacion WMS-TMS» registrada (cada 5 min).'

  Stop-ScheduledTask -TaskName 'OnPrem WMS App' -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'next.*start.*3001|wms-app' -and $_.CommandLine -notmatch 'JRM-TMS' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep 2
  Start-ScheduledTask -TaskName 'OnPrem WMS App'
  Write-Host '3. OnPrem WMS App reiniciada; primera sincronización en 40 s.'
  Start-Sleep 40
  Start-ScheduledTask -TaskName 'OnPrem Sincronizacion WMS-TMS'; Start-Sleep 15
  Get-Content 'C:\JRM-OnPrem\logs\sync-wms-tms.log' -Tail 1

  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar integracion-antes | Select-Object -First 1
  'INTEGRACION_OK'
} catch { "INTEGRACION_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'
