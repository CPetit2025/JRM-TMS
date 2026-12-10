# Hace que ESTA PC resuelva tms., api-tms. y oficina.<dominio> al servidor local (red interna), sin pasar por internet.
# Correr en el servidor (lo exige cambiar-a-dominio.ps1) y en cada PC de oficina, como administrador (se reabre solo).
#   powershell -ExecutionPolicy Bypass -File onprem\tunel\hosts-oficina.ps1 [-Quitar] [-Ip 10.30.100.13]
# Alternativa sin tocar cada PC: crear esos dos nombres en el DNS del router o del dominio de la oficina.
# Celulares y PC de afuera no usan esto: llegan por el túnel de Cloudflare.
param([switch]$Quitar, [string]$Ip = '10.30.100.13', [string]$Dominio = 'jrmlogistica.com')
$ErrorActionPreference = 'Stop'
$esAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $esAdmin) {
  $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', "`"$PSCommandPath`"", '-Ip', $Ip, '-Dominio', $Dominio)
  if ($Quitar) { $a += '-Quitar' }
  Start-Process powershell -Verb RunAs -ArgumentList $a
  Write-Host 'Se abrió una ventana de administrador para terminar.'
  return
}
$hosts = "$env:WINDIR\System32\drivers\etc\hosts"
$marca = '# OnPrem JRM'
$lineas = @(Get-Content $hosts -Encoding ascii | Where-Object { $_ -notmatch [regex]::Escape($marca) })
if (-not $Quitar) { $lineas += "$Ip`ttms.$Dominio api-tms.$Dominio oficina.$Dominio`t$marca" }
Copy-Item $hosts "$hosts.antes-onprem" -Force
Set-Content $hosts $lineas -Encoding ascii
ipconfig /flushdns | Out-Null
foreach ($h in "tms.$Dominio", "api-tms.$Dominio", "oficina.$Dominio") {
  $r = [Net.Dns]::GetHostAddresses($h) | Select-Object -First 1
  Write-Host "$h -> $r"
}
Write-Host "HOSTS_OFICINA_OK$(if ($Quitar) { ' (quitado)' })"
