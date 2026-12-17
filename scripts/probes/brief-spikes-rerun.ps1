# Reruns the Claude brief spikes (2 and 4) with `continue`, after the seat fix that keeps
# CLAUDE_CODE_OAUTH_TOKEN. The token is loaded from the user's saved environment (set by
# brief-spikes-claude.ps1), because a shell started before it was saved does not have it. It is
# never printed.
#   & .\scripts\probes\brief-spikes-rerun.ps1 <spike 2 run id> <spike 4 run id>
param([Parameter(Mandatory = $true)][string]$Spike2Run, [Parameter(Mandatory = $true)][string]$Spike4Run)

Set-Location (Join-Path $PSScriptRoot '..\..')
$saved = [Environment]::GetEnvironmentVariable('CLAUDE_CODE_OAUTH_TOKEN', 'User')
if (-not $saved) { Write-Host 'no CLAUDE_CODE_OAUTH_TOKEN saved for this user; run brief-spikes-claude.ps1 first'; exit 2 }
$env:CLAUDE_CODE_OAUTH_TOKEN = $saved
Remove-Variable saved

Write-Host '--- spike 2 again: Claude writable'
npm run -s engine -- continue $Spike2Run --cap 1
node scripts/probes/brief-spikes.mjs check claude-writable
node scripts/probes/brief-spikes.mjs reset
Write-Host '--- spike 4 again: Claude read-only'
npm run -s engine -- continue $Spike4Run --cap 1
node scripts/probes/brief-spikes.mjs check claude-readonly
Write-Host 'spikes done'
