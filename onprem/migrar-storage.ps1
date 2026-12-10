# Copia los archivos de Storage de la nube al Storage local. En la nube SOLO lista y descarga (API de Storage).
#   powershell -ExecutionPolicy Bypass -File onprem\migrar-storage.ps1                 # todos los buckets de la nube
#   ... -SoloInventario                                                                # cuenta archivos y MB, no copia
#   ... -Buckets evidence,signatures
# Pide UNA vez la service_role key de la nube (Supabase > Project Settings > API) y la guarda cifrada con DPAPI.
# La clave local se lee de C:\JRM-OnPrem\supabase\.env. Reanudable: salta lo que ya está en local con el mismo tamaño.
# Al final restaura el dueño de cada archivo (storage-duenos.tsv que deja copiar-produccion.ps1).
param(
  [string]$Secreto = 'nube-tms-service-role',
  [string]$NubeUrl = 'https://eojfsbogysifxrlrnjvx.supabase.co',
  [string]$LocalUrl = 'http://127.0.0.1:8000',
  [string]$EnvSupabase = 'C:\JRM-OnPrem\supabase\.env',
  [string]$Contenedor = 'supabase-db',
  [string]$Nombre = 'tms',
  [string[]]$Buckets,
  [int]$Concurrencia = 3,
  [switch]$SoloInventario,
  [string]$MapaPrueba,        # solo pruebas: "origen=destino"
  [string]$NubeKeyPrueba      # solo pruebas locales: usar esta clave en vez del secreto
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\lib\docker.ps1"  # docker = motor de la distro OnPremDocker
. "$PSScriptRoot\lib\secretos.ps1"
$salida = "C:\JRM-OnPrem\copias\$Nombre\storage"
New-Item -ItemType Directory -Force $salida | Out-Null
$localKey = ((Get-Content $EnvSupabase) -match '^SERVICE_ROLE_KEY=') -replace '^SERVICE_ROLE_KEY=', '' | Select-Object -First 1
if (-not $localKey) { throw "No se encontró SERVICE_ROLE_KEY en $EnvSupabase" }
$nubeKey = if ($NubeKeyPrueba) { $NubeKeyPrueba } else { Get-OnPremSecreto $Secreto 'service_role key de la base en la nube (Supabase > Project Settings > API)' }

try {
  $env:NUBE_URL = $NubeUrl; $env:NUBE_KEY = $nubeKey; $env:LOCAL_URL = $LocalUrl; $env:LOCAL_KEY = $localKey
  $env:SALIDA = $salida; $env:CONCURRENCIA = "$Concurrencia"; $env:BUCKETS = ($Buckets -join ',')
  $env:SOLO_INVENTARIO = if ($SoloInventario) { '1' } else { '' }; $env:MAPA_PRUEBA = $MapaPrueba
  node "$PSScriptRoot\migrar-storage.mjs"
  $codigo = $LASTEXITCODE
} finally {
  foreach ($v in 'NUBE_URL', 'NUBE_KEY', 'LOCAL_URL', 'LOCAL_KEY', 'SALIDA', 'CONCURRENCIA', 'BUCKETS', 'SOLO_INVENTARIO', 'MAPA_PRUEBA') { Remove-Item "Env:$v" -ErrorAction SilentlyContinue }
}
if ($codigo -eq 1) { throw 'migrar-storage.mjs falló (ver storage.log)' }
if ($SoloInventario) { return }

# Dueños de los archivos (solo base LOCAL)
$duenos = "C:\JRM-OnPrem\copias\$Nombre\storage-duenos.tsv"
if (Test-Path $duenos) {
  docker cp $duenos "${Contenedor}:/tmp/storage-duenos.tsv" | Out-Null
  $sql = "create temp table d (bucket_id text, name text, owner text, owner_id text); copy d from '/tmp/storage-duenos.tsv'; " +
         "update storage.objects o set owner = nullif(d.owner, '')::uuid, owner_id = nullif(d.owner_id, '') from d where o.bucket_id = d.bucket_id and o.name = d.name;"
  $sql | docker exec -i $Contenedor psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1
  docker exec $Contenedor rm -f /tmp/storage-duenos.tsv
  Write-Host 'Dueños de los archivos restaurados.'
}
$conteo = docker exec $Contenedor psql -U postgres -d postgres -X -At -c "select bucket_id || '|' || count(*) || '|' || coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects group by bucket_id order by bucket_id"
Write-Host "Local (bucket|archivos|bytes):"; $conteo | ForEach-Object { "  $_" }
$ref = "C:\JRM-OnPrem\copias\$Nombre\storage-nube-conteo.txt"
if (Test-Path $ref) { Write-Host 'Nube (bucket|archivos|bytes):'; Get-Content $ref | ForEach-Object { "  $_" } }
if ($codigo -eq 2) { Write-Warning "Hubo errores: $salida\errores.tsv" }
