# Evita que Windows Update reinicie solo este servidor (el 15-dic-2026 reinició a las 23:24 y cortó el flujo).
# Los parches se siguen descargando e instalando; el reinicio queda pendiente mientras haya una sesión abierta
# y se hace a mano en un momento tranquilo (ver docs/onprem/contexto.md). Se autoeleva (acepte el aviso de Windows).
# Deshacer: powershell -ExecutionPolicy Bypass -File onprem\windows-update-sin-reinicio.ps1 -Deshacer
param([switch]$Deshacer)
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Esta ventana no es de administrador: se abrirá otra como administrador (acepte el aviso de Windows).' -ForegroundColor Yellow
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  if ($Deshacer) { $a += '-Deshacer' }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $a
  exit 0
}
$log = 'C:\JRM-OnPrem\logs\windows-update.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar wu-antes | Select-Object -First 1
  $wu = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate'
  $au = "$wu\AU"
  if ($Deshacer) {
    foreach ($n in 'NoAutoRebootWithLoggedOnUsers', 'AUOptions') { Remove-ItemProperty -Path $au -Name $n -ErrorAction SilentlyContinue }
    foreach ($n in 'SetActiveHours', 'ActiveHoursStart', 'ActiveHoursEnd', 'SetAutoRestartNotificationDisable') { Remove-ItemProperty -Path $wu -Name $n -ErrorAction SilentlyContinue }
    Write-Host 'Políticas de reinicio quitadas.'
  } else {
    New-Item -Path $au -Force | Out-Null
    # 4 = descargar e instalar solos; con una sesión abierta no reinicia (NoAutoRebootWithLoggedOnUsers)
    Set-ItemProperty -Path $au -Name AUOptions -Type DWord -Value 4
    Set-ItemProperty -Path $au -Name NoAutoRebootWithLoggedOnUsers -Type DWord -Value 1
    # Respaldo: horario activo de 18 h (06:00 a 24:00), el máximo que permite Windows
    Set-ItemProperty -Path $wu -Name SetActiveHours -Type DWord -Value 1
    Set-ItemProperty -Path $wu -Name ActiveHoursStart -Type DWord -Value 6
    Set-ItemProperty -Path $wu -Name ActiveHoursEnd -Type DWord -Value 0
    Write-Host 'Políticas aplicadas:'
    Get-ItemProperty $au | Select-Object AUOptions, NoAutoRebootWithLoggedOnUsers | Format-List | Out-String | Write-Host
    Get-ItemProperty $wu | Select-Object SetActiveHours, ActiveHoursStart, ActiveHoursEnd | Format-List | Out-String | Write-Host
  }
  & gpupdate.exe /target:computer /force | Out-Null
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar wu-antes | Select-Object -First 1
  Write-Host 'WU_OK'
} catch {
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
} finally {
  Stop-Transcript | Out-Null
}
