# Pasos de seguridad (fase 2.h) que necesitan administrador, juntos para aprobar un solo UAC. Idempotente.
#   Clic derecho en PowerShell > Ejecutar como administrador, y luego:
#   powershell -ExecutionPolicy Bypass -File C:\JRM-OnPrem\app\onprem\admin-seguridad.ps1
#   Opcional: -SincronizarHora  (activa la hora por internet de Windows; hoy usa solo el reloj del equipo)
# No toca las tareas JRM* (robots del ERP): las compara antes y después.
param([switch]$SincronizarHora)
$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # Se vuelve a abrir como administrador: Windows muestra su aviso (UAC) y la persona decide.
  Write-Host 'Esta ventana no es de administrador: se abrirá otra como administrador (acepte el aviso de Windows).' -ForegroundColor Yellow
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  if ($SincronizarHora) { $a += '-SincronizarHora' }
  Start-Process powershell.exe -Verb RunAs -ArgumentList $a
  exit 0
}
$log = 'C:\JRM-OnPrem\logs\admin-seguridad.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Transcript -Path $log -Append | Out-Null
try {
  & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Guardar admin-seguridad-antes | Select-Object -First 1

  # 1. Firewall: puertos HTTPS del proxy interno (Caddy) solo desde la red local.
  $r = 'OnPrem HTTPS interno'
  Remove-NetFirewallRule -DisplayName $r -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName $r -Direction Inbound -Protocol TCP -LocalPort 443, 8443, 3443, 8543 -RemoteAddress LocalSubnet -EdgeTraversalPolicy Block -Action Allow | Out-Null
  Write-Host '1. Firewall: 443, 8443, 3443 y 8543 solo LocalSubnet.'

  # 2. Archivos con claves y respaldos: solo SYSTEM, Administradores y el usuario que instaló (dueño de las tareas OnPrem).
  $usuario = (Get-CimInstance Win32_ComputerSystem).UserName
  if (-not $usuario) { $usuario = "$env:COMPUTERNAME\tms" }
  $permisos = @('*S-1-5-18:F', '*S-1-5-32-544:F', "${usuario}:F")
  foreach ($f in 'C:\JRM-OnPrem\supabase\.env', 'C:\JRM-OnPrem\app\.env.local', 'C:\JRM-OnPrem\wms-app\.env.local', 'C:\JRM-OnPrem\supabase-wms\.env') {
    if (Test-Path $f) { & icacls $f /inheritance:r /grant:r @permisos | Out-Null; if ($LASTEXITCODE) { throw "icacls falló en $f" } }
  }
  & takeown /F C:\JRM-OnPrem\respaldos /R /A /D S | Out-Null
  & icacls C:\JRM-OnPrem\respaldos /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "${usuario}:(OI)(CI)F" /T /Q | Out-Null
  if ($LASTEXITCODE) { throw 'icacls falló en C:\JRM-OnPrem\respaldos' }
  Write-Host "2. Claves (.env) y respaldos: solo SYSTEM, Administradores y $usuario."

  # 3. (Opcional) Hora de Windows por internet. Los certificados HTTPS se emiten con la hora correcta: con el reloj
  #    atrasado, esta PC los ve «aún no válidos» un par de minutos tras cada renovación.
  if ($SincronizarHora) {
    Set-Service w32time -StartupType Automatic; Start-Service w32time
    & w32tm /config /manualpeerlist:'time.windows.com,0x9 pool.ntp.org,0x9' /syncfromflags:manual /update | Out-Null
    & w32tm /resync /force | Out-Null
    Write-Host "3. Hora sincronizada por internet: $((& w32tm /query /source) -join ' ')"
  } else { Write-Host '3. Hora de Windows: sin cambios (use -SincronizarHora para activarla).' }

  $cmp = & powershell -NoProfile -ExecutionPolicy Bypass -File C:\JRM-OnPrem\tools\foto-robots.ps1 -Comparar admin-seguridad-antes
  $cmp | Select-Object -First 1
  'ADMIN_SEGURIDAD_OK'
} catch { "ADMIN_SEGURIDAD_ERROR: $_" } finally { Stop-Transcript | Out-Null }
Read-Host 'Listo. Pulse Enter para cerrar'
