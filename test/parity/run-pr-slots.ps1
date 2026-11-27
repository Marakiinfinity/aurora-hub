# Parity harness: runs the real Get-PrSlotPlan of pr-slots.ps1 on a list of
# cases (one author's PRs, the limit, the preferred PR) and prints each plan,
# as JSON. Used by test/parity/pr-slots.test.ts; the port must plan the same.
param(
    [Parameter(Mandatory)] [string]$SlotsScript,
    [Parameter(Mandatory)] [string]$CasesFile
)
$ErrorActionPreference = 'Stop'

# pr-slots.ps1 only assigns variables and defines functions.
. $SlotsScript

$cases = Get-Content -Raw -LiteralPath $CasesFile | ConvertFrom-Json
$out = @(foreach ($c in $cases) {
    $items = @($c.items | ForEach-Object {
        [pscustomobject]@{ Number = [int]$_.number; Draft = [bool]$_.draft; Waiting = [bool]$_.waiting; OnHold = [bool]$_.onHold
            Protected = [bool]$_.protected; Reviewed = [bool]$_.reviewed; Created = [string]$_.created }
    })
    $preferred = $null
    if ($null -ne $c.preferred) { $preferred = [int]$c.preferred }
    $p = Get-PrSlotPlan $items ([int]$c.limit) $preferred
    [ordered]@{ wait = @($p.Wait | ForEach-Object { [int]$_ }); back = @($p.Back | ForEach-Object { [int]$_ }); unlabel = @($p.Unlabel | ForEach-Object { [int]$_ }) }
})
ConvertTo-Json -InputObject $out -Depth 4 -Compress
