# Parity harness: runs the real rules of review-queue.ps1 (scripts/tools,
# with the review-claim.ps1 and pr-slots.ps1 it reads beside it) on a list of
# cases (PR nodes, the issues their bodies name, a reviewer, a time) and
# prints what they make of each, as JSON. Used by
# test/parity/review-queue.test.ts; the port must say the same.
param(
    [Parameter(Mandatory)] [string]$QueueScript,
    [Parameter(Mandatory)] [string]$CasesFile
)
$ErrorActionPreference = 'Stop'

# review-queue.ps1 only assigns variables and defines functions.
. $QueueScript

function Iso($t) { if ($null -eq $t) { $null } else { $t.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } }

# As review-queue.ps1 reads GitHub's JSON: ConvertFrom-Json, its times turned as it turns them.
$cases = Get-Content -Raw -LiteralPath $CasesFile | ConvertFrom-Json
$out = @(foreach ($c in $cases) {
    $now = ConvertTo-UtcTime $c.now
    $issues = @{}
    foreach ($p in $c.issues.PSObject.Properties) {
        $issues[[int]$p.Name] = [pscustomobject]@{ Title = [string]$p.Value.title; Labels = @($p.Value.labels | ForEach-Object { [string]$_ }) }
    }
    $items = @($c.nodes | ForEach-Object { ConvertTo-QueueItem $_ $issues })
    $entries = @(Get-ReviewQueue $items $c.me $now)
    $pend = Get-PendingReviews $entries $c.me
    [ordered]@{
        entries = @($entries | ForEach-Object {
            [ordered]@{
                number = $_.Number; tier = $_.Tier; kind = $_.Kind; rank = $_.Rank; since = (Iso $_.Since); state = $_.State
                reviewer = $_.Reviewer; mine = [bool]$_.Mine; queued = [bool]$_.Queued; skip = $_.Skip; skipKind = $_.SkipKind
                notes = @($_.Notes); ci = $_.Ci; conflict = [bool]$_.Conflict
            }
        })
        order = @(Get-OrderedReviewQueue $entries | ForEach-Object { $_.Number })
        merge = @($pend.Merge | ForEach-Object { $_.Number })
        decision = @($pend.Decision | ForEach-Object { $_.Number })
    }
})
ConvertTo-Json -InputObject $out -Depth 8 -Compress
