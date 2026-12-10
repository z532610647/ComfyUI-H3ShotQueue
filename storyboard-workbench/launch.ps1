$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$storyboardNode = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' }
if (!(Test-Path -LiteralPath $storyboardNode)) { throw '未找到本机 Node.js，请安装 Node.js 后再打开。' }
$storyboardUri = 'http://127.0.0.1:8773'
$storyboardReady = $false
try { $response = Invoke-WebRequest -Uri $storyboardUri -TimeoutSec 2; $storyboardReady = $response.Content -like '*连续文章工作台*' } catch {}
if (!$storyboardReady) {
 $storyboardProcess = Start-Process -FilePath $storyboardNode -ArgumentList ('"' + (Join-Path $PSScriptRoot 'server.cjs') + '"') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
 $storyboardProcess.Id | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'server.pid')
 Start-Sleep -Milliseconds 900
}
Start-Process $storyboardUri
