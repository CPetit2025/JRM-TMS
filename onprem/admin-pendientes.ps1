# Pasos de JRM local que necesitan administrador, juntos para aprobar un solo UAC. Idempotente.
#   Clic derecho en PowerShell > Ejecutar como administrador, y luego:
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\admin-pendientes.ps1
# No toca las tareas JRM* (robots del ERP): las compara antes y después.
$ErrorActionPreference = 'Stop'
$log = 'C:\JRM-OnPrem\logs\admin-pendientes.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar admin-antes | Select-Object -First 1

  # 1. Firewall: 3000 y 8000 solo desde la red interna; la regla de Docker Desktop también.
  foreach ($r in @(@{ n = 'OnPrem App 3000'; p = 3000 }, @{ n = 'OnPrem Supabase 8000'; p = 8000 })) {
    Remove-NetFirewallRule -DisplayName $r.n -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $r.n -Direction Inbound -Protocol TCP -LocalPort $r.p -RemoteAddress LocalSubnet -Action Allow | Out-Null
  }
  # La regla de Docker Desktop trae «Aplazar a usuario» (EdgeTraversalPolicy DeferToUser), que Windows no permite
  # combinar con un filtro de origen: se pasa a Block (cruce NAT/Teredo, no se usa) junto con LocalSubnet.
  # Si falla, se avisa y se sigue con los demás pasos.
  try {
    Get-NetFirewallRule -DisplayName 'Docker Desktop Backend' -ErrorAction SilentlyContinue | Where-Object Direction -eq 'Inbound' |
      Set-NetFirewallRule -EdgeTraversalPolicy Block -RemoteAddress LocalSubnet -ErrorAction Stop
    Write-Host '1. Firewall: 3000/8000 y Docker Desktop Backend solo LocalSubnet.'
  } catch { Write-Warning "1. Firewall: 3000/8000 OK; no se pudo limitar 'Docker Desktop Backend': $_" }

  # 2. Tarea «OnPrem Docker»: arranca Docker Engine en WSL al encender, sin sesión (S4U: no guarda contraseña).
  #    En modo prueba registra en C:\JRM-OnPrem\logs\arranque-docker.log cada minuto durante 30 min.
  $yo = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\JRM-OnPrem\app\onprem\wsl\arranque.ps1" -Prueba'
  $ajustes = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
  $principal = New-ScheduledTaskPrincipal -UserId $yo -LogonType S4U -RunLevel Limited
  Register-ScheduledTask -TaskName 'OnPrem Docker' -Action $accion -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $ajustes -Principal $principal -Force | Out-Null
  Write-Host "2. Tarea 'OnPrem Docker' registrada (S4U, $yo, al encender)."

  # 3. Reiniciar la app local para que tome la última compilación (npm run build ya hecho por el usuario normal).
  if (Get-ScheduledTask -TaskName 'OnPrem App' -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName 'OnPrem App'
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'next.*start|next-server' -and $_.CommandLine -notmatch 'JRM-TMS' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Sleep 3
    Start-ScheduledTask -TaskName 'OnPrem App'
    Write-Host '3. OnPrem App reiniciada.'
  }

  $cmp = & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar admin-antes
  $cmp | Select-Object -First 1
  'ADMIN_OK'
} catch { "ADMIN_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'
