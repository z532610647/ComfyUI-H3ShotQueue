$storyboardPidFile = Join-Path $PSScriptRoot 'server.pid'
if (Test-Path -LiteralPath $storyboardPidFile) {
 $storyboardProcessId = [int](Get-Content -LiteralPath $storyboardPidFile)
 $storyboardProcess = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $storyboardProcessId)
 $storyboardServerPath = Join-Path $PSScriptRoot 'server.cjs'
 if ($storyboardProcess -and $storyboardProcess.Name -eq 'node.exe' -and $storyboardProcess.CommandLine -match [regex]::Escape($storyboardServerPath)) {
  Stop-Process -Id $storyboardProcessId
 }
}
