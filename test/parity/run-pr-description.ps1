# Parity harness: runs the real Get-PrDescriptionProblems of
# pr-description.ps1 on a list of PR bodies (each asked for How to test or
# not) and prints what it found, as JSON: per body, its list of sentences
# and the steps Get-PrTestSteps reads in its How to test section. Used by
# test/parity/pr-description.test.ts; the port must find the same.
param(
    [Parameter(Mandatory)] [string]$RulesScript,
    [Parameter(Mandatory)] [string]$BodiesFile
)
$ErrorActionPreference = 'Stop'

# pr-description.ps1 only assigns variables and defines functions.
. $RulesScript

$bodies = Get-Content -Raw -LiteralPath $BodiesFile | ConvertFrom-Json
$out = @(foreach ($b in $bodies) {
    $sections = Get-PrSections ([string]$b.body)
    $key = Find-PrSection $sections $PrTestSection
    $text = ''
    if ($null -ne $key) { $text = $sections[$key] }
    [pscustomobject]@{
        problems = @(Get-PrDescriptionProblems ([string]$b.body) ([bool]$b.asked))
        steps    = @(Get-PrTestSteps $text | ForEach-Object { [ordered]@{ number = $_.Number; step = $_.Step; expect = $_.Expect } })
    }
})
ConvertTo-Json -InputObject $out -Depth 5 -Compress
