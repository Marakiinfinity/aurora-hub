# Parity harness: runs the real Get-PrRows and Get-PanelRows of prs.ps1 on a
# list of GraphQL pullRequest nodes and prints what they decided, as JSON.
# Used by test/parity/parity.test.ts; the port must decide the same.
param(
    [Parameter(Mandatory)] [string]$PrsScript,
    [Parameter(Mandatory)] [string]$NodesFile
)
$ErrorActionPreference = 'Stop'

# prs.ps1 only assigns variables and defines functions at top level.
. $PrsScript

$nodes = Get-Content -Raw -LiteralPath $NodesFile | ConvertFrom-Json
$GitHub.Data = [pscustomobject]@{ data = [pscustomobject]@{ repository = [pscustomobject]@{ open = [pscustomobject]@{ nodes = @($nodes) } } } }

# prs.ps1 names two colours differently from the Hub's view model.
$colour = @{ muted_dim = 'muted'; violet_light = 'neutral' }
function Iso($d) { if ($d) { ([datetime]$d).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss'Z'") } else { $null } }

$rows = @(Get-PrRows | ForEach-Object {
    [ordered]@{
        number        = [int]$_.Number
        ciState       = $_.CiState
        ciLabel       = $_.Ci
        ciSince       = Iso $_.CiSince
        queueState    = $_.QueueState
        queueLabel    = $_.Queue
        queuePosition = [int]$_.QueuePosition
        reviewState   = $_.ReviewState
        reviewLabel   = $_.Verdict
        waiting       = $_.Waiting
        status        = $(if ($colour.ContainsKey($_.Status)) { $colour[$_.Status] } else { $_.Status })
        hidden        = [bool]$_.OnHold
    }
})
$order = @(Get-PanelRows | ForEach-Object { [int]$_.Number })

[ordered]@{ rows = $rows; order = $order } | ConvertTo-Json -Depth 5 -Compress
