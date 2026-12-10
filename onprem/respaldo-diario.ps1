# Respaldo diario de la base local a una carpeta FUERA del servidor (otra PC, NAS o disco externo).
#   Probar una vez:   powershell -ExecutionPolicy Bypass -File onprem\respaldo-diario.ps1 -Destino \\nas\respaldos\jrm
#   Programar 02:00:  ... -Destino \\nas\respaldos\jrm -Registrar
# Guarda un archivo por día y borra los de más de -Dias días. Restaurar: ver onprem\README.md.
param(
  [Parameter(Mandatory)][string]$Destino,
  [int]$Dias = 30,
  [string]$Contenedor = 'supabase-db',
  [switch]$Registrar
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"  # docker = motor de la distro OnPremDocker
if ($Registrar) {
  $accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Destino `"$Destino`" -Dias $Dias"
  Register-ScheduledTask -TaskName 'OnPrem Respaldo diario' -Action $accion -Trigger (New-ScheduledTaskTrigger -Daily -At 2am) -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
  Write-Host "Respaldo programado todos los días a las 02:00 hacia $Destino"
  return
}

New-Item -ItemType Directory -Force $Destino | Out-Null
$archivo = "jrm-tms-$(Get-Date -Format yyyyMMdd-HHmm).dump"
docker exec $Contenedor pg_dump -U postgres -d postgres -Fc --schema=public --schema=auth --schema=storage -f "/tmp/$archivo"
if ($LASTEXITCODE) { throw 'pg_dump falló' }
docker cp "${Contenedor}:/tmp/$archivo" (Join-Path $Destino $archivo)
$copia = $LASTEXITCODE
docker exec $Contenedor rm -f "/tmp/$archivo"
if ($copia) { throw "No se pudo copiar el respaldo a $Destino" }
if ((Get-Item (Join-Path $Destino $archivo)).Length -lt 1MB) { throw "El respaldo $archivo pesa menos de 1 MB: revisar" }
Get-ChildItem $Destino -Filter 'jrm-tms-*.dump' | Where-Object LastWriteTime -lt (Get-Date).AddDays(-$Dias) | Remove-Item
Write-Host "Respaldo listo: $(Join-Path $Destino $archivo)"
