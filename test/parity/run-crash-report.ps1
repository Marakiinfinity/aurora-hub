# Parity harness: runs the real Read-CrashReport, Get-OsFamily and
# Get-TriageSignature of crash-triage.ps1 on a list of issue bodies and
# prints what they read, as JSON. Used by test/parity/crash-report.test.ts;
# the port must read the same.
param(
    [Parameter(Mandatory)] [string]$TriageScript,
    [Parameter(Mandatory)] [string]$BodiesFile
)
$ErrorActionPreference = 'Stop'

# crash-triage.ps1 only assigns variables and defines functions.
. $TriageScript

$bodies = Get-Content -Raw -LiteralPath $BodiesFile | ConvertFrom-Json
$out = @(foreach ($b in $bodies) {
    $r = Read-CrashReport ([string]$b.body)
    $report = $null
    $os = $null
    if ($r) {
        $report = [ordered]@{ version = $r.Version; kind = $r.Kind; system = $r.System; gpu = $r.Gpu }
        $os = Get-OsFamily $r.System
    }
    [ordered]@{ report = $report; os = $os; signature = Get-TriageSignature ([string]$b.body) }
})
ConvertTo-Json -InputObject $out -Depth 4 -Compress
