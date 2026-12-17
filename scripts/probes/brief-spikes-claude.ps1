# Runs the Claude brief spikes (2 and 4) with a Claude Code OAuth token the developer pastes in.
# The token is read hidden, saved as the user variable CLAUDE_CODE_OAUTH_TOKEN for later shells,
# and set for this shell so the engine runs below have it. It is never printed.
#   & .\scripts\probes\brief-spikes-claude.ps1 <spike 2 run id>
param([Parameter(Mandatory = $true)][string]$Spike2Run)

# Not 'Stop': in Windows PowerShell 5.1 a native command's stderr under *> becomes a terminating
# error, and the engine writes its own refusals (a full usage window) there.
Set-Location (Join-Path $PSScriptRoot '..\..')

$secure = Read-Host 'Paste your Claude token (hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
if (-not ($token -replace '\s', '')) { Write-Host 'no token given; nothing done'; exit 2 }
[Environment]::SetEnvironmentVariable('CLAUDE_CODE_OAUTH_TOKEN', ($token -replace '\s', ''), 'User')
$env:CLAUDE_CODE_OAUTH_TOKEN = ($token -replace '\s', '')
Remove-Variable token, secure
Write-Host 'token saved for new shells and set for this one'

Write-Host '--- spike 2: continue the Claude writable brief'
npm run -s engine -- continue $Spike2Run --cap 1 *> sandbox/spikes/spike2-continue.log
Write-Host "spike 2 exit $LASTEXITCODE"
node scripts/probes/brief-spikes.mjs check claude-writable *> sandbox/spikes/spike2-check.log

Write-Host '--- spike 4: Claude read-only brief'
node scripts/probes/brief-spikes.mjs reset
npm run -s engine -- brief sandbox/spikes/hello.md --on claude --effort medium --read-only --repo sandbox/spikes/brief-repo --cap 2 --name 'Spike 4: Claude read-only' *> sandbox/spikes/spike4.log
Write-Host "spike 4 exit $LASTEXITCODE"
node scripts/probes/brief-spikes.mjs check claude-readonly *> sandbox/spikes/spike4-check.log
Write-Host 'spikes done'
