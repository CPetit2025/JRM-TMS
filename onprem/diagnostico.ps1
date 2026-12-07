# Diagnóstico de SOLO LECTURA de la PC servidor antes de instalar JRM local. No instala ni cambia nada.
#   powershell -ExecutionPolicy Bypass -File onprem\diagnostico.ps1
# Copie el resultado (o el archivo diagnostico-<PC>.txt que deja en el Escritorio) y envíelo para revisarlo.
$ErrorActionPreference = 'Continue'
$salida = Join-Path ([Environment]::GetFolderPath('Desktop')) "diagnostico-$env:COMPUTERNAME.txt"

& {
  $os = Get-CimInstance Win32_OperatingSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  "== Equipo: $env:COMPUTERNAME  ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
  "Windows: $($os.Caption) $($os.Version)"
  "CPU: $($cpu.Name) · $($cpu.NumberOfLogicalProcessors) hilos · virtualización en firmware: $($cpu.VirtualizationFirmwareEnabled)"
  'RAM total: {0:N1} GB · libre ahora: {1:N1} GB' -f ($os.TotalVisibleMemorySize / 1MB), ($os.FreePhysicalMemory / 1MB)
  "Último reinicio: $($os.LastBootUpTime)"
  Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { 'Disco {0} libre: {1:N0} GB de {2:N0} GB' -f $_.DeviceID, ($_.FreeSpace / 1GB), ($_.Size / 1GB) }

  "`n== Requisitos"
  foreach ($c in 'wsl', 'docker', 'git', 'node') { '{0,-7} {1}' -f $c, $(if (Get-Command $c -ErrorAction SilentlyContinue) { 'instalado' } else { 'FALTA' }) }
  if (Get-Command node -ErrorAction SilentlyContinue) { "node $(node -v)" }
  if (Get-Command wsl -ErrorAction SilentlyContinue) { 'WSL: ' + ((wsl --status 2>&1) -replace "`0", '' | Where-Object { $_ } | Select-Object -First 3) -join ' | ' }
  $reinicio = Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending'
  "Reinicio pendiente de Windows Update: $reinicio"

  "`n== Robots (tareas JRM*): no se tocan"
  Get-ScheduledTask -TaskName 'JRM*' -ErrorAction SilentlyContinue | ForEach-Object {
    $i = $_ | Get-ScheduledTaskInfo
    '{0,-34} estado={1,-8} usuario={2,-18} último={3:yyyy-MM-dd HH:mm} resultado={4} próximo={5:yyyy-MM-dd HH:mm}' -f $_.TaskName, $_.State, $_.Principal.UserId, $i.LastRunTime, $i.LastTaskResult, $i.NextRunTime
  }
  $robotsRam = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'node|powershell|EXCEL' }
  'Memoria usada por node/powershell/Excel ahora: {0:N1} GB' -f (($robotsRam | Measure-Object WorkingSet64 -Sum).Sum / 1GB)

  "`n== Puertos que usaría JRM local (deben estar libres)"
  foreach ($p in 3000, 5432, 6543, 8000, 8443) {
    $uso = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue | Select-Object -First 1
    '{0,-5} {1}' -f $p, $(if ($uso) { "OCUPADO por $((Get-Process -Id $uso.OwningProcess).ProcessName)" } else { 'libre' })
  }
  "`n== Red"
  Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { "$($_.InterfaceAlias): $($_.IPAddress) ($($_.PrefixOrigin))" }
} *>&1 | Tee-Object -FilePath $salida

Write-Host "`nResultado guardado en $salida"
