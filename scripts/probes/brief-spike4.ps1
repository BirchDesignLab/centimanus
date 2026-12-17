# Spike 4 (Claude read-only brief) with the weekly limit raised to 95 for this one run, on the
# developer's word (12-16-26). Loads the saved Claude token; never prints it.
Set-Location (Join-Path $PSScriptRoot '..\..')
$env:CLAUDE_CODE_OAUTH_TOKEN = [Environment]::GetEnvironmentVariable('CLAUDE_CODE_OAUTH_TOKEN', 'User')
node scripts/probes/brief-spikes.mjs reset
npm run -s engine -- run engine/workflows/brief.js --cap 2 --args sandbox/spikes/s4/args.json --seats sandbox/spikes/s4/seats.json --cwd sandbox/spikes/brief-repo
Write-Host "spike 4 exit $LASTEXITCODE"
node scripts/probes/brief-spikes.mjs check claude-readonly
