# Robots del ERP para el sistema LOCAL (fase 2.f): copia de los robots de producción que lee el mismo ERP (cuenta de
# solo lectura) y carga SOLO en el TMS y WMS locales. Los robots de producción (tareas JRM*, %LOCALAPPDATA%\JRM-TMS)
# no se tocan: este script no lee ni escribe esa carpeta.
#
#   1. Preparar (copia, ajusta y npm ci):   powershell -ExecutionPolicy Bypass -File onprem\robots\robots-locales.ps1
#   2. Cuentas (las escribe usted):          ... -Credenciales      (ERP solo lectura, robot TMS, robot WMS)
#   3. Prueba sin cargar nada:               ... -Revisar
#   4. Tareas OnPrem (quedan DESACTIVADAS):  ... -Registrar
#   5. Activar / desactivar:                 ... -Activar | -Desactivar
#
# Carpeta: C:\JRM-OnPrem\robots\{erp-auto,wms-auto}. Tareas: «OnPrem Robot ERP» (07:30 y cada 3 h, media hora después
# de producción para no leer el ERP a la vez), «OnPrem Robot ERP (Actualizar ahora)» y «OnPrem Robot ingresos WMS»
# (cada minuto; la base local decide si toca). Corren con el usuario actual y sesión iniciada, como los de producción.
param([switch]$Credenciales, [switch]$Revisar, [switch]$Registrar, [switch]$Activar, [switch]$Desactivar)
$ErrorActionPreference = 'Stop'
$raiz = 'C:\JRM-OnPrem\robots'
$erp = Join-Path $raiz 'erp-auto'; $wms = Join-Path $raiz 'wms-auto'
$tmsWeb = 'http://10.30.100.13:3000'; $wmsWeb = 'http://10.30.100.13:3001'
$tmsApi = 'http://10.30.100.13:8000'; $wmsApi = 'http://10.30.100.13:8100'
$tareas = 'OnPrem Robot ERP', 'OnPrem Robot ERP (Actualizar ahora)', 'OnPrem Robot ingresos WMS'
$prohibido = 'eojfsbogysifxrlrnjvx|glecgvomkaqmkfkhtxhi|supabase\.co|vercel\.app|jrmlogistica\.app'

function Get-Anon([string]$envLocal) {
  $l = Get-Content $envLocal | Where-Object { $_ -like 'NEXT_PUBLIC_SUPABASE_ANON_KEY=*' } | Select-Object -First 1
  if (-not $l) { throw "Sin NEXT_PUBLIC_SUPABASE_ANON_KEY en $envLocal" }
  $l.Substring($l.IndexOf('=') + 1).Trim()
}
# Ninguna configuración ni valor por defecto del robot local puede apuntar a producción
function Assert-SoloLocal {
  foreach ($f in "$erp\config.json", "$wms\config.json") {
    if (-not (Test-Path $f)) { throw "Falta ${f}: corra primero el paso Preparar" }
    if ((Get-Content $f -Raw) -match $prohibido) { throw "$f apunta a producción: se detiene" }
  }
  foreach ($f in "$erp\cargar.mjs", "$erp\cargar-wms.mjs") {
    if ((Select-String -Path $f -Pattern "process\.env\.\w+_URL \|\| '([^']*)'" | ForEach-Object { $_.Matches[0].Groups[1].Value }) -match $prohibido) { throw "$f tiene producción como dirección por defecto" }
  }
}

if ($Credenciales) {
  Assert-SoloLocal
  Write-Host 'Se pedirán tres cuentas. Se guardan cifradas (DPAPI): solo este usuario de Windows en esta PC puede leerlas.' -ForegroundColor Cyan
  $c = Get-Credential -UserName ReportesDespachoFlex -Message 'Cuenta de SOLO LECTURA del ERP (FLEXLINE), la misma del robot de producción'
  if (-not $c) { throw 'Cancelado' }; $c | Export-Clixml (Join-Path $raiz 'flexline.xml')
  $c = Get-Credential -Message 'Usuario del TMS LOCAL para el robot (el mismo usuario del robot de producción; la copia trae su contraseña)'
  if (-not $c) { throw 'Cancelado' }; $c | Export-Clixml (Join-Path $erp 'credencial.xml')
  $c = Get-Credential -Message 'Usuario del WMS LOCAL para el robot de ingresos (permiso almacen-carga)'
  if (-not $c) { throw 'Cancelado' }; $c | Export-Clixml (Join-Path $wms 'credencial.xml')
  foreach ($d in $raiz, $erp, $wms) { icacls $d /inheritance:r /grant:r "${env:USERDOMAIN}\${env:USERNAME}:(OI)(CI)F" 'SYSTEM:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null }
  Write-Host 'CREDENCIALES_OK' -ForegroundColor Green
  return
}

if ($Revisar) {
  Assert-SoloLocal
  Write-Host '== ERP -> TMS y WMS locales (lee el ERP, abre la pantalla de carga y se detiene sin aplicar)' -ForegroundColor Cyan
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$erp\ejecutar.ps1" -Revisar
  $a = $LASTEXITCODE
  Write-Host '== Ingresos WMS local (sin aplicar)' -ForegroundColor Cyan
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$wms\ejecutar.ps1" -Revisar
  $b = $LASTEXITCODE
  Write-Host "Últimos logs: $erp\logs y $wms\logs"
  if ($a -or $b) { Write-Host "REVISION_ERROR (erp=$a wms=$b)" -ForegroundColor Red; exit 1 }
  Write-Host 'REVISION_OK' -ForegroundColor Green
  return
}

if ($Registrar) {
  Assert-SoloLocal
  foreach ($f in "$raiz\flexline.xml", "$erp\credencial.xml", "$wms\credencial.xml") { if (-not (Test-Path $f)) { throw "Falta ${f}: corra -Credenciales" } }
  $quien = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
  $ps = { param($archivo, $extra) New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$archivo`" $extra" }
  $cadaMinuto = { $t = New-ScheduledTaskTrigger -Daily -At '00:00'; $t.Repetition = (New-ScheduledTaskTrigger -Once -At '00:00' -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 1)).Repetition; $t }
  $fijo = New-ScheduledTaskTrigger -Daily -At '07:30'
  $fijo.Repetition = (New-ScheduledTaskTrigger -Once -At '07:30' -RepetitionInterval (New-TimeSpan -Hours 3) -RepetitionDuration (New-TimeSpan -Hours 12 -Minutes 5)).Repetition
  $aj55 = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 55) -MultipleInstances IgnoreNew
  $aj30 = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $tareas[0] -Action (& $ps "$erp\ejecutar.ps1" '') -Trigger $fijo -Principal $quien -Settings $aj55 -Force | Out-Null
  Register-ScheduledTask -TaskName $tareas[1] -Action (& $ps "$erp\ejecutar.ps1" '-Solicitudes') -Trigger (& $cadaMinuto) -Principal $quien -Settings $aj55 -Force | Out-Null
  Register-ScheduledTask -TaskName $tareas[2] -Action (& $ps "$wms\ejecutar.ps1" '') -Trigger (& $cadaMinuto) -Principal $quien -Settings $aj30 -Force | Out-Null
  $tareas | ForEach-Object { Disable-ScheduledTask -TaskName $_ | Out-Null }
  Write-Host "Tareas registradas y DESACTIVADAS: $($tareas -join ', '). Para encenderlas: -Activar" -ForegroundColor Green
  return
}

if ($Activar -or $Desactivar) {
  if ($Activar) { Assert-SoloLocal }
  foreach ($t in $tareas) { if ($Activar) { Enable-ScheduledTask -TaskName $t | Out-Null } else { Disable-ScheduledTask -TaskName $t | Out-Null } }
  Get-ScheduledTask -TaskName 'OnPrem Robot*' | ForEach-Object { "{0}: {1}" -f $_.TaskName, $_.State }
  return
}

# --- Preparar: copia del código del repositorio (igual al instalado en producción), ajustado a esta carpeta y a lo local
$fuenteErp = 'C:\JRM-OnPrem\app\scripts\erp-auto'; $fuenteWms = 'C:\JRM-OnPrem\wms-app\scripts\wms-auto'
New-Item -ItemType Directory -Force $erp, $wms, "$erp\logs", "$wms\logs" | Out-Null
Get-ChildItem $fuenteErp -File | Where-Object Name -notin 'config.json', 'credencial.xml' | Copy-Item -Destination $erp -Force
Get-ChildItem $fuenteWms -File | Where-Object Name -notin 'config.json', 'credencial.xml' | Copy-Item -Destination $wms -Force
Remove-Item "$erp\instalar-pc.ps1" -ErrorAction SilentlyContinue  # instala los de producción: aquí no aplica

function Set-Reemplazo([string]$f, [string]$viejo, [string]$nuevo) {
  $t = [IO.File]::ReadAllText($f)
  if (-not $t.Contains($viejo)) { throw "No se encontró en $f el texto a ajustar: $viejo" }
  $bom = $f -like '*.ps1'
  [IO.File]::WriteAllText($f, $t.Replace($viejo, $nuevo), (New-Object Text.UTF8Encoding $bom))
}
# La carpeta del robot es la suya (no %LOCALAPPDATA%\JRM-TMS) y la instalación de producción queda bloqueada
Set-Reemplazo "$erp\ejecutar.ps1" "`$destino = Join-Path `$env:LOCALAPPDATA 'JRM-TMS\erp-auto'" "`$destino = `$PSScriptRoot  # OnPrem: robot local"
Set-Reemplazo "$erp\ejecutar.ps1" 'if ($Instalar) {' "if (`$Instalar -or `$InstalarSolicitudes) { throw 'Robot local: se configura con onprem\robots\robots-locales.ps1' }`r`nif (`$Instalar) {"
Set-Reemplazo "$wms\ejecutar.ps1" "`$destino = Join-Path `$env:LOCALAPPDATA 'JRM-TMS\wms-auto'" "`$destino = `$PSScriptRoot  # OnPrem: robot local"
Set-Reemplazo "$wms\ejecutar.ps1" "`$nombreTarea = 'JRM WMS ingresos para etiquetas'" "`$nombreTarea = 'OnPrem Robot ingresos WMS'"
Set-Reemplazo "$wms\ejecutar.ps1" 'if ($Instalar) {' "if (`$Instalar) { throw 'Robot local: se configura con onprem\robots\robots-locales.ps1' }`r`nif (`$false) {"
# Direcciones por defecto: las locales (si faltara la variable, nunca se cae en producción)
Set-Reemplazo "$erp\cargar.mjs" "process.env.TMS_URL || 'https://jrm-tms.vercel.app'" "process.env.TMS_URL || '$tmsWeb'"
Set-Reemplazo "$erp\cargar-wms.mjs" "process.env.WMS_URL || 'https://wms.jrmlogistica.app'" "process.env.WMS_URL || '$wmsWeb'"
# El robot de ingresos solo acepta sitios WMS de producción: el local acepta ÚNICAMENTE el WMS local
Set-Reemplazo "$wms\cargar-entrada.mjs" "const wmsHost=host==='wms.jrmlogistica.app'||" "const wmsHost=url==='$wmsWeb' // OnPrem: solo el WMS local`r`nconst _produccion=host==='wms.jrmlogistica.app'||"

@{ actualizable = $null; stock = $null; supabaseUrl = $tmsApi; supabaseAnon = (Get-Anon 'C:\JRM-OnPrem\app\.env.local') } | ConvertTo-Json | Set-Content "$erp\config.json" -Encoding UTF8
@{ entrada = $null; traspaso = $null; url = $wmsWeb; supabaseUrl = $wmsApi; supabaseAnon = (Get-Anon 'C:\JRM-OnPrem\wms-app\.env.local') } | ConvertTo-Json | Set-Content "$wms\config.json" -Encoding UTF8
Assert-SoloLocal

$npm = Join-Path (Split-Path (Get-Command node).Source) 'npm.cmd'
foreach ($d in $erp, $wms) {
  Push-Location $d
  try { $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; & $npm $(if (Test-Path "$d\package-lock.json") { 'ci' } else { 'install' }) --omit=dev --no-audit --no-fund 2>&1 | Select-Object -Last 2; $code = $LASTEXITCODE; $ErrorActionPreference = $prev; if ($code) { throw "npm ci falló en $d" } }
  finally { Pop-Location }
}
Write-Host "PREPARAR_OK en $raiz. Siguiente: -Credenciales" -ForegroundColor Green
