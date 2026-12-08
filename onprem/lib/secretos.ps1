# Secretos de JRM local (cadenas de conexión, claves de la nube) guardados FUERA de git y cifrados con DPAPI:
# solo el mismo usuario de Windows en esta misma PC puede descifrarlos. Se piden una sola vez con Read-Host.
#   . "$PSScriptRoot\lib\secretos.ps1"
#   $cadena = Get-OnPremSecreto 'nube-tms' 'Cadena de conexión de la base TMS en la nube (postgresql://...)'
#   Remove-OnPremSecreto 'nube-tms'   # para volver a pedirla (p. ej. tras rotar la contraseña)
$script:CarpetaSecretos = 'C:\JRM-OnPrem\secretos'

function Initialize-OnPremCarpetaSecretos {
  if (Test-Path $script:CarpetaSecretos) { return }
  New-Item -ItemType Directory -Force $script:CarpetaSecretos | Out-Null
  # Solo el usuario actual, SYSTEM y Administradores; sin herencia.
  $yo = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  icacls $script:CarpetaSecretos /inheritance:r /grant:r "${yo}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
}

function Get-OnPremSecreto([Parameter(Mandatory)][string]$Nombre, [string]$Pregunta = "Valor de $Nombre") {
  Initialize-OnPremCarpetaSecretos
  $archivo = Join-Path $script:CarpetaSecretos "$Nombre.xml"
  if (Test-Path $archivo) { $seguro = Import-Clixml $archivo }
  else {
    $seguro = Read-Host $Pregunta -AsSecureString
    if ($seguro.Length -eq 0) { throw "No se escribió $Nombre." }
    $seguro | Export-Clixml $archivo
    Write-Host "Guardado cifrado en $archivo (solo este usuario en esta PC puede leerlo)."
  }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

function Remove-OnPremSecreto([Parameter(Mandatory)][string]$Nombre) {
  Remove-Item (Join-Path $script:CarpetaSecretos "$Nombre.xml") -ErrorAction SilentlyContinue
}
