# Pasos del WMS local que necesitan administrador, juntos para aprobar un solo UAC. Idempotente.
#   Clic derecho en PowerShell > Ejecutar como administrador, y luego:
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\admin-wms.ps1
# No toca las tareas JRM* (robots del ERP): las compara antes y después.
$ErrorActionPreference = 'Stop'
$log = 'C:\JRM-OnPrem\logs\admin-wms.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar admin-wms-antes | Select-Object -First 1

  # 1. Firewall: app WMS (3001) y su Supabase (8100) solo desde la red interna. El firewall de WSL hereda estas reglas.
  foreach ($r in @(@{ n = 'OnPrem WMS App 3001'; p = 3001 }, @{ n = 'OnPrem Supabase WMS 8100'; p = 8100 })) {
    Remove-NetFirewallRule -DisplayName $r.n -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $r.n -Direction Inbound -Protocol TCP -LocalPort $r.p -RemoteAddress LocalSubnet -EdgeTraversalPolicy Block -Action Allow | Out-Null
  }
  Write-Host '1. Firewall: 3001 y 8100 solo LocalSubnet.'

  # 2. Tarea «OnPrem WMS App»: igual que «OnPrem App» (TMS), en el puerto 3001.
  $accion = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c npm start -- -p 3001 -H 0.0.0.0 >> "C:\JRM-OnPrem\logs\wms-app.log" 2>&1' -WorkingDirectory 'C:\JRM-OnPrem\wms-app'
  $ajustes = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName 'OnPrem WMS App' -Action $accion -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $ajustes -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
  Stop-ScheduledTask -TaskName 'OnPrem WMS App' -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'next.*start.*3001|wms-app' -and $_.CommandLine -notmatch 'JRM-TMS' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-ScheduledTask -TaskName 'OnPrem WMS App'
  Write-Host '2. Tarea OnPrem WMS App registrada e iniciada (puerto 3001).'

  # 3. Reiniciar la app del TMS para que tome la compilación con el enlace al WMS del login.
  if (Get-ScheduledTask -TaskName 'OnPrem App' -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName 'OnPrem App'
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'next.*start' -and $_.CommandLine -notmatch '3001|wms-app|JRM-TMS' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Sleep 3
    Start-ScheduledTask -TaskName 'OnPrem App'
    Write-Host '3. OnPrem App (TMS) reiniciada.'
  }

  $cmp = & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar admin-wms-antes
  $cmp | Select-Object -First 1
  'ADMIN_WMS_OK'
} catch { "ADMIN_WMS_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'
