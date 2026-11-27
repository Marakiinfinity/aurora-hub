# Parity harness: runs the real Get-PrDescriptionProblems of
# pr-description.ps1 on a list of PR bodies and prints what it found, as
# JSON (one list of sentences per body). Used by
# test/parity/pr-description.test.ts; the port must find the same.
param(
    [Parameter(Mandatory)] [string]$RulesScript,
    [Parameter(Mandatory)] [string]$BodiesFile
)
$ErrorActionPreference = 'Stop'

# pr-description.ps1 only assigns variables and defines functions.
. $RulesScript

$bodies = Get-Content -Raw -LiteralPath $BodiesFile | ConvertFrom-Json
$out = @(foreach ($b in $bodies) { , @(Get-PrDescriptionProblems ([string]$b.body)) })
ConvertTo-Json -InputObject $out -Depth 3 -Compress
