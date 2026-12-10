# Segunda parte del cambio a HTTPS (tras cambiar-a-https.ps1), con administrador. Idempotente.
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\admin-https.ps1
# 1. Este equipo confía en la raíz «JRM OnPrem Raiz» (almacén del equipo: navegadores y Node de las apps).
# 2. Tareas «OnPrem App» (3000) y «OnPrem WMS App» (3001) con NODE_EXTRA_CA_CERTS, y reinicio de ambas.
# No toca las tareas JRM* (robots del ERP): las compara antes y después.
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Esta ventana no es de administrador: se abrirá otra como administrador (acepte el aviso de Windows).' -ForegroundColor Yellow
  Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  exit 0
}
$log = 'C:\JRM-OnPrem\logs\admin-https.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar admin-https-antes | Select-Object -First 1
  $raiz = 'C:\JRM-OnPrem\jrm-onprem-raiz.crt'
  if (-not (Test-Path $raiz)) { throw "Falta $raiz" }
  $c = New-Object Security.Cryptography.X509Certificates.X509Certificate2 $raiz
  if ($c.Subject -ne 'CN=JRM OnPrem Raiz') { throw "La raíz no es la esperada: $($c.Subject)" }
  Import-Certificate -FilePath $raiz -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Write-Host "1. Raíz de confianza instalada en este equipo (huella $($c.Thumbprint))."

  $ajustes = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
  $apps = @(
    @{ Tarea = 'OnPrem App';     Dir = 'C:\JRM-OnPrem\app';     Puerto = 3000; Log = 'C:\JRM-OnPrem\app.log';            Excluir = '3001|wms-app|JRM-TMS' },
    @{ Tarea = 'OnPrem WMS App'; Dir = 'C:\JRM-OnPrem\wms-app'; Puerto = 3001; Log = 'C:\JRM-OnPrem\logs\wms-app.log'; Excluir = 'JRM-TMS' }
  )
  foreach ($a in $apps) {
    $arg = "/c set `"NODE_EXTRA_CA_CERTS=$raiz`" && npm start -- -p $($a.Puerto) -H 0.0.0.0 >> `"$($a.Log)`" 2>&1"
    $accion = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $arg -WorkingDirectory $a.Dir
    Register-ScheduledTask -TaskName $a.Tarea -Action $accion -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $ajustes -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
    Stop-ScheduledTask -TaskName $a.Tarea -ErrorAction SilentlyContinue
    $patron = if ($a.Puerto -eq 3001) { 'next.*start.*3001|wms-app' } else { 'next.*start' }
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match $patron -and $_.CommandLine -notmatch $a.Excluir } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Sleep 2
    Start-ScheduledTask -TaskName $a.Tarea
    Write-Host "2. $($a.Tarea) registrada con NODE_EXTRA_CA_CERTS y reiniciada (puerto $($a.Puerto))."
  }

  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar admin-https-antes | Select-Object -First 1
  'ADMIN_HTTPS_OK'
} catch { "ADMIN_HTTPS_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'
