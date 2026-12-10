# Lo ejecuta la tarea «OnPrem Sincronizacion WMS-TMS» cada 5 min (equivale al Vercel Cron del WMS en la nube).
# Llama la ruta local del WMS con CRON_SECRET (leído de wms-app\.env.local, fuera de git) y deja una línea en el log.
$log = 'C:\JRM-OnPrem\logs\sync-wms-tms.log'
try {
  $secreto = (Get-Content 'C:\JRM-OnPrem\wms-app\.env.local' | Where-Object { $_ -like 'CRON_SECRET=*' } | Select-Object -First 1) -replace '^CRON_SECRET=', ''
  $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3001/api/wms/tms-cron' -Headers @{ Authorization = "Bearer $secreto" } -TimeoutSec 90
  $linea = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $($r.StatusCode) $($r.Content)"
} catch {
  $cuerpo = ''; if ($_.Exception.Response) { try { $cuerpo = (New-Object IO.StreamReader $_.Exception.Response.GetResponseStream()).ReadToEnd() } catch {} }
  $linea = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ERROR $($_.Exception.Message) $cuerpo"
}
Add-Content -Path $log -Value $linea.Substring(0, [Math]::Min(500, $linea.Length)) -Encoding UTF8
if ((Get-Item $log).Length -gt 2MB) { Get-Content $log -Tail 2000 | Set-Content "$log.tmp" -Encoding UTF8; Move-Item "$log.tmp" $log -Force }
