# Envío automático de Guía + Packing List por correo (parche onprem\parches\zz-correo-documentos.sql, guía
# docs\onprem\correo-documentos.md). Sin parámetros procesa la cola una vez; la tarea lo corre cada 5 min.
#   Guardar la clave de Resend:  correo.ps1 -Clave      (se escribe en la ventana; queda cifrada, fuera de git)
#   Registrar la tarea:          correo.ps1 -Instalar   (como administrador, una vez)
#   Quitar la tarea:             correo.ps1 -Quitar
param([switch]$Clave, [switch]$Instalar, [switch]$Quitar)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\..\lib\docker.ps1"
. "$PSScriptRoot\..\lib\secretos.ps1"
Add-Type -AssemblyName System.Security
$OutputEncoding = New-Object Text.UTF8Encoding $false
$tarea = 'OnPrem Correo documentos'
$archivoClave = 'C:\JRM-OnPrem\secretos\resend.dat'
$log = 'C:\JRM-OnPrem\logs\correo-documentos.log'
$vistas = 'C:\JRM-OnPrem\correo-simulacion'

if ($Clave) {
  Initialize-OnPremCarpetaSecretos
  $s = Read-Host 'Clave de Resend (re_...)' -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { $t = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
  if ($t -notmatch '^re_\w{10,}$') { throw 'Eso no parece una clave de Resend: empieza con re_. No se guardó nada.' }
  # Cifrado de máquina (no de usuario): la tarea corre sin sesión abierta. La carpeta solo la leen este usuario, SYSTEM y Administradores.
  [IO.File]::WriteAllBytes($archivoClave, [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t), $null, 'LocalMachine'))
  Write-Host "Clave guardada y cifrada en $archivoClave."
  return
}
if ($Quitar) { Unregister-ScheduledTask -TaskName $tarea -Confirm:$false; Write-Host "Tarea «$tarea» quitada."; return }
if ($Instalar) {
  $accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $disparo = New-ScheduledTaskTrigger -Once -At (Get-Date).Date.AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $ajustes = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew -StartWhenAvailable
  $ppal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel Highest
  Register-ScheduledTask -TaskName $tarea -Action $accion -Trigger $disparo -Settings $ajustes -Principal $ppal -Force | Out-Null
  Write-Host "Tarea «$tarea» registrada (cada 5 min)."
  return
}

function Invoke-Psql([string]$sql) {
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $r = $sql | docker exec -i supabase-db psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  if ($code) { throw "psql: $r" }
  ($r | Out-String).Trim()
}
function Write-Log([string]$m) {
  $linea = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"
  Add-Content -Path $log -Value $linea -Encoding UTF8
  Write-Host $linea
}

try {
  $e = Invoke-Psql 'select public.correo_doc_encolar();' | ConvertFrom-Json
  if ($e.modo -eq 'APAGADO') { return }
  if ($e.nuevos -or $e.resumen) { Write-Log "En cola: $($e.nuevos) despacho(s), $($e.resumen) resumen ($($e.modo))" }
  # Sin clave no se toma nada: queda en cola y sale cuando se guarde
  if ($e.modo -ne 'SIMULACION' -and -not (Test-Path $archivoClave)) { Write-Host 'Falta la clave de Resend (correo.ps1 -Clave).'; return }
  $cola = Invoke-Psql "set client_encoding='UTF8'; select replace(encode(convert_to(public.correo_doc_tomar(10)::text, 'UTF8'), 'base64'), chr(10), '');"
  $cola = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($cola))
  if ($cola -eq '[]') { return }

  $claves = Get-Content "$PSScriptRoot\..\..\.env.local"
  $env:SUPABASE_URL = 'http://127.0.0.1:8000'
  $env:SUPABASE_KEY = (($claves | Where-Object { $_ -like 'SUPABASE_SERVICE_ROLE_KEY=*' }) -replace '^[^=]+=', '').Trim().Trim('"')
  $env:RESEND_KEY = if ($e.modo -ne 'SIMULACION') { [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($archivoClave), $null, 'LocalMachine')) } else { '' }
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $salida = $cola | & node "$PSScriptRoot\enviar-documentos.cjs" $vistas 2>&1
  $code = $LASTEXITCODE; $ErrorActionPreference = $prev
  $env:RESEND_KEY = ''; $env:SUPABASE_KEY = ''
  foreach ($linea in $salida) {
    $t = "$linea".Trim()
    if (-not $t.StartsWith('{')) { if ($t) { Write-Log "node: $t" }; continue }
    $r = $t | ConvertFrom-Json
    $q = { param($v) if ($null -eq $v) { 'NULL' } else { "'" + ([string]$v).Replace("'", "''") + "'" } }
    Invoke-Psql "select public.correo_doc_resultado('$([guid]$r.id)', $(([bool]$r.ok).ToString().ToLower()), $(& $q $r.proveedor), $(& $q $r.error), $(([bool]$r.definitivo).ToString().ToLower()));" | Out-Null
    Write-Log "$($r.id) $(if ($r.ok) { if ($e.modo -eq 'SIMULACION') { 'simulado' } else { 'enviado' } } else { "error: $($r.error)" })"
  }
  if ($code) { throw "node terminó con código $code" }
} catch { Write-Log "ERROR: $($_.Exception.Message)"; exit 1 }
