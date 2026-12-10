# «docker» para los scripts de Windows: el motor corre en la distro WSL OnPremDocker (arranca sin sesión), no en
# Docker Desktop. Uso: . "$PSScriptRoot\lib\docker.ps1"  (después, «docker ...» funciona como antes).
#   - Las rutas de Windows (C:\..., también en «-v C:\...:/dest») se traducen a /mnt/c/...
#   - «-e NOMBRE» sin valor pasa la variable de Windows a la distro (WSLENV), sin ponerla en la línea de comandos.
#   - La entrada por tubería («$sql | docker exec -i ...») llega al comando.
#   - Se usa «wsl --exec» (sin shell intermedio): los argumentos llegan igual que a docker.exe.
# Si Docker Desktop vuelve a ser el motor (migrar-a-distro.ps1 -Revertir), definir $env:ONPREM_DOCKER = 'desktop'.
$script:OnPremWsl = @("$env:ProgramFiles\WSL\wsl.exe", "$env:WINDIR\System32\wsl.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$script:OnPremDistro = 'OnPremDocker'

function ConvertTo-OnPremRutaWsl([string]$a) {
  if ($a -match '^([A-Za-z]):\\([^:]*)(:.*)?$') {
    return '/mnt/' + $Matches[1].ToLower() + '/' + ($Matches[2] -replace '\\', '/') + $Matches[3]
  }
  $a
}

function docker {
  if ($env:ONPREM_DOCKER -eq 'desktop') {
    $exe = Get-Command docker.exe -CommandType Application | Select-Object -First 1
    if ($MyInvocation.ExpectingInput) { $input | & $exe.Source @args } else { & $exe.Source @args }
    return
  }
  $traducidos = New-Object System.Collections.Generic.List[string]
  $pasar = New-Object System.Collections.Generic.List[string]
  for ($i = 0; $i -lt $args.Count; $i++) {
    $a = [string]$args[$i]
    if ($a -eq '-e' -and $i + 1 -lt $args.Count -and ([string]$args[$i + 1]) -match '^[A-Za-z_][A-Za-z0-9_]*$') { $pasar.Add([string]$args[$i + 1]) }
    $traducidos.Add((ConvertTo-OnPremRutaWsl $a))
  }
  $wslenvAntes = $env:WSLENV
  if ($pasar.Count) { $env:WSLENV = (@($pasar | ForEach-Object { "$_/u" }) + @($wslenvAntes) | Where-Object { $_ }) -join ':' }
  try {
    if ($MyInvocation.ExpectingInput) { $input | & $script:OnPremWsl -d $script:OnPremDistro -u root --exec docker @traducidos }
    else { & $script:OnPremWsl -d $script:OnPremDistro -u root --exec docker @traducidos }
  } finally { $env:WSLENV = $wslenvAntes }
}
