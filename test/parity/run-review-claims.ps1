# Parity harness: runs the real rules of review-claim.ps1 (scripts/tools,
# with the pr-slots.ps1 it reads beside it) on a list of cases (a PR node,
# a reviewer, a time) and prints what they make of each, as JSON. Used by
# test/parity/review-claims.test.ts; the port must say the same.
param(
    [Parameter(Mandatory)] [string]$ClaimScript,
    [Parameter(Mandatory)] [string]$CasesFile
)
$ErrorActionPreference = 'Stop'

# review-claim.ps1 only assigns variables and defines functions.
. $ClaimScript

function Iso($t) { if ($null -eq $t) { $null } else { $t.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } }

# As review-claim.ps1 reads GitHub's JSON: ConvertFrom-Json, its times turned as it turns them.
$cases = Get-Content -Raw -LiteralPath $CasesFile | ConvertFrom-Json
$out = @(foreach ($c in $cases) {
    $now = ConvertTo-UtcTime $c.now
    $item = ConvertTo-ClaimItem $c.node
    $hold = Get-ReReviewHold $item $now
    [ordered]@{
        claims = @($item.Claims | ForEach-Object { [ordered]@{ login = $_.Login; since = (Iso $_.Since) } })
        hold = $(if ($hold) { [ordered]@{ reviewer = $hold.Reviewer; since = (Iso $hold.Since); until = (Iso $hold.Until) } } else { $null })
        refusal = Get-ClaimRefusal $item $c.me $now
        claimed = [bool](Test-ClaimedBy $item $c.me)
        earlier = Get-EarlierClaim $item $c.me
        status = @(Get-ClaimStatus $item $now | ForEach-Object {
            [ordered]@{ login = $_.Login; since = (Iso $_.Since); lastWord = (Iso $_.LastWord); days = $_.Days; stale = [bool]$_.Stale }
        })
    }
})
ConvertTo-Json -InputObject $out -Depth 6 -Compress
