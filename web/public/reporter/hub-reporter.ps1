<#
.SYNOPSIS
  Aurora Hub agent task reporter: tells the team's Hub which Aurora tasks
  (worktrees) are open on this PC, so they show in "Work in progress".

.DESCRIPTION
  Every 2 minutes it lists the worktrees of your Aurora Viewer checkout (the
  ones new-task.ps1 makes in ../work/) and sends, for each: the folder name,
  the branch, the last commit's time and subject, how many files are changed,
  when one last changed, and how many commits are ahead of origin/main.
  No paths, no file names, no code. It only reads git: it never changes your
  repository. A finished task disappears when end-task.ps1 removes its
  worktree.

  It needs a "report" token from the Hub (Settings), which can only send these
  reports and reads nothing. The token is kept in your own settings folder,
  never in a repository.

  Works with Windows PowerShell 5.1 and PowerShell 7 (Windows, Linux, macOS).

.EXAMPLE
  ./hub-reporter.ps1 -Setup -Hub https://hub.example.org
  Asks for the token and your Aurora folder, checks them with one report,
  then starts the reporter with your session (Windows: a scheduled task at
  logon; Linux: a systemd user service; macOS: a launch agent).

.EXAMPLE
  ./hub-reporter.ps1 -Status
  Shows the settings (token masked), whether it runs, and what it would send.

.EXAMPLE
  ./hub-reporter.ps1 -Uninstall
  Stops it and removes it from your session; offers to delete the settings.
#>
[CmdletBinding()]
param(
  [switch]$Setup,
  [switch]$Run,
  [switch]$Once,
  [switch]$Status,
  [switch]$Hook,
  [switch]$Uninstall,
  # The Hub's address, for -Setup.
  [string]$Hub,
  # Where the settings live (tests); default: %APPDATA%\aurora-hub or ~/.config/aurora-hub.
  [string]$ConfigDir
)

$ErrorActionPreference = 'Stop'
$Version = '1'
$TaskName = 'Aurora Hub reporter'
$ServiceName = 'aurora-hub-reporter'

# Windows PowerShell 5.1 knows no $IsWindows.
$OnWindows = ($PSVersionTable.PSEdition -eq 'Desktop') -or $IsWindows
$OnMac = (-not $OnWindows) -and $IsMacOS

# git prints UTF-8: read it as such (accented commit subjects, file names).
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
# Windows PowerShell 5.1 may not offer TLS 1.2 by default.
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

function Get-ConfigDir {
  if ($ConfigDir) { return $ConfigDir }
  if ($env:AURORA_HUB_REPORTER_DIR) { return $env:AURORA_HUB_REPORTER_DIR }
  if ($OnWindows) { return (Join-Path $env:APPDATA 'aurora-hub') }
  $base = $env:XDG_CONFIG_HOME
  if (-not $base) { $base = Join-Path $HOME '.config' }
  return (Join-Path $base 'aurora-hub')
}

$Dir = Get-ConfigDir
$ConfigFile = Join-Path $Dir 'reporter.json'
$LogFile = Join-Path $Dir 'reporter.log'
$AgentDir = Join-Path $Dir 'agent'
$Installed = Join-Path $Dir 'hub-reporter.ps1'

function Write-Log([string]$Message) {
  try {
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 200KB) {
      $keep = Get-Content $LogFile -Tail 200
      Set-Content -Path $LogFile -Value $keep -Encoding UTF8
    }
    Add-Content -Path $LogFile -Value ('{0} {1}' -f (Get-Date).ToString('s'), $Message) -Encoding UTF8
  } catch { }
}

function Read-Config {
  if (-not (Test-Path $ConfigFile)) { return $null }
  return (Get-Content $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json)
}

function Save-Config($Config) {
  New-Item -ItemType Directory -Force -Path $Dir | Out-Null
  $json = $Config | ConvertTo-Json
  [IO.File]::WriteAllText($ConfigFile, $json, (New-Object Text.UTF8Encoding $false))
  # The token is in there: only you may read it.
  if (-not $OnWindows) { & chmod 600 $ConfigFile }
}

function Invoke-Git([string]$Path, [string[]]$GitArgs) {
  # Windows PowerShell 5.1 turns a native command's stderr into errors: with
  # 'Stop', a git warning would end the script.
  $ErrorActionPreference = 'Continue'
  $out = & git -C $Path @GitArgs 2>$null
  if ($LASTEXITCODE -ne 0) { return $null }
  return $out
}

function ConvertTo-Iso($Date) {
  if ($null -eq $Date) { return $null }
  return ([DateTime]$Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
}

# The main checkout, from any folder of it or of one of its worktrees.
function Resolve-Repo([string]$Path) {
  $common = Invoke-Git $Path @('rev-parse', '--path-format=absolute', '--git-common-dir')
  if (-not $common) { return $null }
  return (Split-Path ([string]$common).Trim() -Parent)
}

# The worktrees other than the main checkout: each is a task.
function Get-Worktrees([string]$Repo) {
  $lines = Invoke-Git $Repo @('worktree', 'list', '--porcelain')
  $list = New-Object System.Collections.ArrayList
  if (-not $lines) { return , $list }
  $current = $null
  foreach ($line in @($lines) + @('')) {
    if ($line -like 'worktree *') {
      $current = @{ Path = $line.Substring(9); Branch = $null }
    } elseif ($line -like 'branch refs/heads/*' -and $current) {
      $current.Branch = $line.Substring(18)
    } elseif ($line -eq '' -and $current) {
      [void]$list.Add($current)
      $current = $null
    }
  }
  # The first one is the main checkout.
  if ($list.Count -gt 0) { $list.RemoveAt(0) }
  return , $list
}

function Get-TaskInfo($Worktree, [string]$Base) {
  $path = $Worktree.Path
  $name = Split-Path $path -Leaf
  $task = [ordered]@{ name = $name; branch = $Worktree.Branch }

  $log = Invoke-Git $path @('log', '-1', '--format=%cI%x1f%s')
  if ($log) {
    $parts = ([string]@($log)[0]).Split([char]0x1f, 2)
    $task.lastCommitAt = ConvertTo-Iso ([DateTimeOffset]::Parse($parts[0]).UtcDateTime)
    if ($parts.Count -gt 1) { $task.lastCommit = $parts[1] }
  }

  $ahead = Invoke-Git $path @('rev-list', '--count', "$Base..HEAD")
  if ($ahead) { $task.ahead = [int]([string]@($ahead)[0]) }

  # Changed files (with -z: no quoting, renames give "R  new\0old").
  $raw = Invoke-Git $path @('status', '--porcelain=v1', '-z', '--untracked-files=all')
  $files = New-Object System.Collections.ArrayList
  if ($raw) {
    $tokens = ([string]::Join("`n", @($raw))).Split([char]0)
    for ($i = 0; $i -lt $tokens.Count; $i++) {
      $t = $tokens[$i]
      if ($t.Length -lt 4 -or $t[2] -ne ' ') { continue }
      [void]$files.Add($t.Substring(3))
      if ($t[0] -eq 'R' -or $t[0] -eq 'C') { $i++ }
    }
  }
  $task.changedFiles = $files.Count
  $newest = $null
  foreach ($f in ($files | Select-Object -First 500)) {
    $full = Join-Path $path $f
    if (Test-Path -LiteralPath $full -PathType Leaf) {
      $at = (Get-Item -LiteralPath $full -Force).LastWriteTimeUtc
      if ($null -eq $newest -or $at -gt $newest) { $newest = $at }
    }
  }
  if ($newest) { $task.lastChangeAt = ConvertTo-Iso $newest }

  # The Claude Code hook's mark (-Hook), when installed.
  $mark = Join-Path $AgentDir $name
  if (Test-Path -LiteralPath $mark) { $task.agentAt = ConvertTo-Iso (Get-Item -LiteralPath $mark).LastWriteTimeUtc }
  return $task
}

function Get-Report($Config) {
  $tasks = New-Object System.Collections.ArrayList
  $base = 'origin/main'
  if ($Config.base) { $base = $Config.base }
  foreach ($w in (Get-Worktrees $Config.repo)) {
    if (-not (Test-Path -LiteralPath $w.Path)) { continue }
    [void]$tasks.Add((Get-TaskInfo $w $base))
  }
  return [ordered]@{ machine = $Config.machine; version = $Version; tasks = @($tasks) }
}

function Send-Report($Config, $Report) {
  $json = $Report | ConvertTo-Json -Depth 5 -Compress
  $headers = @{ Authorization = "Bearer $($Config.token)" }
  $uri = $Config.hub.TrimEnd('/') + '/api/work/report'
  $body = [Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Method Put -Uri $uri -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec 20
}

function Get-Error($Err) {
  $msg = $Err.Exception.Message
  if ($Err.ErrorDetails -and $Err.ErrorDetails.Message) { $msg = "$msg $($Err.ErrorDetails.Message)" }
  return $msg
}

function Show-HookHelp {
  if ($OnWindows) {
    $cmd = "powershell -NoProfile -ExecutionPolicy Bypass -File \`"$($Installed.Replace('\', '\\'))\`" -Hook"
  } else {
    $cmd = "$((Get-Process -Id $PID).Path) -NoProfile -File $Installed -Hook"
  }
  Write-Host ''
  Write-Host 'Optional: "agent active" times from Claude Code. Add this to your own'
  Write-Host 'Claude Code settings (~/.claude/settings.json, under "hooks"), not to a repository:'
  Write-Host ''
  Write-Host ('  "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "' + $cmd + '" }] }],')
  Write-Host ('  "Stop": [{ "hooks": [{ "type": "command", "command": "' + $cmd + '" }] }]')
}

function Install-Service {
  if ($OnWindows) {
    $arg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Installed`" -Run"
    Stop-WindowsReporter
    try {
      $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
      $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5)
      Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
        -Description 'Sends your Aurora worktrees to the team Hub (Work in progress).' -Force | Out-Null
      Start-ScheduledTask -TaskName $TaskName
      Write-Host "Started, and starts at each logon (Task Scheduler: '$TaskName')."
    } catch {
      # A logon task may need an administrator: the Startup folder needs none.
      $shell = New-Object -ComObject WScript.Shell
      $link = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) "$TaskName.lnk"))
      $link.TargetPath = 'powershell.exe'
      $link.Arguments = $arg
      $link.WindowStyle = 7
      $link.Save()
      Start-Process powershell.exe -ArgumentList $arg -WindowStyle Hidden
      Write-Host 'Started, and starts at each logon (Startup folder).'
    }
  } elseif ($OnMac) {
    $agents = Join-Path $HOME 'Library/LaunchAgents'
    New-Item -ItemType Directory -Force -Path $agents | Out-Null
    $plist = Join-Path $agents "org.aurora-hub.reporter.plist"
    $pwsh = (Get-Process -Id $PID).Path
    @"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>org.aurora-hub.reporter</string>
  <key>ProgramArguments</key><array><string>$pwsh</string><string>-NoProfile</string><string>-File</string><string>$Installed</string><string>-Run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
"@ | Set-Content -Path $plist -Encoding UTF8
    & launchctl unload $plist 2>$null
    & launchctl load $plist
    Write-Host "Started, and starts at each login (launch agent org.aurora-hub.reporter)."
  } else {
    $units = Join-Path $HOME '.config/systemd/user'
    New-Item -ItemType Directory -Force -Path $units | Out-Null
    $pwsh = (Get-Process -Id $PID).Path
    @"
[Unit]
Description=Aurora Hub agent task reporter

[Service]
ExecStart="$pwsh" -NoProfile -File "$Installed" -Run
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
"@ | Set-Content -Path (Join-Path $units "$ServiceName.service") -Encoding UTF8
    & systemctl --user daemon-reload
    & systemctl --user enable --now "$ServiceName.service"
    & systemctl --user restart "$ServiceName.service"
    Write-Host "Started, and starts with your session (systemctl --user status $ServiceName)."
  }
}

# The reporter started by the task or the Startup folder, and both of those.
function Stop-WindowsReporter {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  $link = Join-Path ([Environment]::GetFolderPath('Startup')) "$TaskName.lnk"
  if (Test-Path $link) { Remove-Item $link }
  Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*hub-reporter.ps1*-Run*' -and $_.ProcessId -ne $PID } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Uninstall-Service {
  if ($OnWindows) {
    Stop-WindowsReporter
  } elseif ($OnMac) {
    $plist = Join-Path $HOME 'Library/LaunchAgents/org.aurora-hub.reporter.plist'
    if (Test-Path $plist) { & launchctl unload $plist 2>$null; Remove-Item $plist }
  } else {
    & systemctl --user disable --now "$ServiceName.service" 2>$null
    $unit = Join-Path $HOME ".config/systemd/user/$ServiceName.service"
    if (Test-Path $unit) { Remove-Item $unit; & systemctl --user daemon-reload }
  }
}

# --- Claude Code hook: marks the worktree as "agent active". Fast, no network, never fails.
if ($Hook) {
  try {
    $data = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $dir = [string]$data.cwd
    while ($dir) {
      $git = Join-Path $dir '.git'
      if (Test-Path -LiteralPath $git -PathType Leaf) {
        # A worktree (its .git is a file): mark it.
        New-Item -ItemType Directory -Force -Path $AgentDir | Out-Null
        $mark = Join-Path $AgentDir (Split-Path $dir -Leaf)
        Set-Content -LiteralPath $mark -Value (Get-Date).ToString('o')
        break
      }
      if (Test-Path -LiteralPath $git) { break } # the main checkout: not a task
      $parent = Split-Path $dir -Parent
      if ($parent -eq $dir) { break }
      $dir = $parent
    }
  } catch { }
  exit 0
}

if ($Setup) {
  $old = Read-Config
  if (-not $Hub -and $old) { $Hub = $old.hub }
  while (-not $Hub) { $Hub = Read-Host 'Hub address (https://…)' }
  $Hub = $Hub.TrimEnd('/')

  $defaultRepo = Resolve-Repo (Get-Location).Path
  if (-not $defaultRepo -and $old) { $defaultRepo = $old.repo }
  $repo = $null
  while (-not $repo) {
    $answer = Read-Host "Your Aurora Viewer folder [$defaultRepo]"
    if (-not $answer) { $answer = $defaultRepo }
    if ($answer) { $repo = Resolve-Repo $answer }
    if (-not $repo) { Write-Host 'Not a git checkout. Give the folder of your Aurora Viewer clone.' }
  }

  $defaultMachine = [Environment]::MachineName
  if ($old -and $old.machine) { $defaultMachine = $old.machine }
  $machine = Read-Host "Name for this PC, shown on the Hub [$defaultMachine]"
  if (-not $machine) { $machine = $defaultMachine }

  $secure = Read-Host 'Report token from the Hub (Settings, kind "Report my agent tasks")' -AsSecureString
  $token = (New-Object System.Net.NetworkCredential('', $secure)).Password.Trim()
  if (-not $token -and $old) { $token = $old.token }

  $config = [ordered]@{ hub = $Hub; repo = $repo; machine = $machine; token = $token; base = 'origin/main' }
  try {
    $result = Send-Report $config (Get-Report $config)
  } catch {
    Write-Host "The Hub refused the report: $(Get-Error $_)"
    Write-Host 'Check the address and that the token is a "report" one. Nothing was installed.'
    exit 1
  }
  Save-Config $config
  if ($PSCommandPath -ne $Installed) { Copy-Item -LiteralPath $PSCommandPath -Destination $Installed -Force }
  Write-Host "Reported $($result.tasks) task(s) from $machine."
  Install-Service
  Show-HookHelp
  exit 0
}

if ($Uninstall) {
  Uninstall-Service
  Write-Host 'Stopped and removed from your session.'
  $answer = Read-Host "Delete the saved settings and token too ($Dir)? [y/N]"
  if ($answer -match '^[yY]') { Remove-Item -Recurse -Force $Dir; Write-Host 'Deleted.' }
  Write-Host 'Revoke the token on the Hub (Settings) if you no longer use it.'
  exit 0
}

$config = Read-Config
if (-not $config) {
  Write-Host "Not set up yet: run this script with -Setup -Hub <address>."
  exit 1
}

if ($Status) {
  $masked = if ($config.token) { $config.token.Substring(0, [Math]::Min(8, $config.token.Length)) + '…' } else { '(none)' }
  Write-Host "Hub:     $($config.hub)"
  Write-Host "Aurora:  $($config.repo)"
  Write-Host "PC name: $($config.machine)"
  Write-Host "Token:   $masked"
  if (Test-Path $LogFile) { Write-Host "Last log lines ($LogFile):"; Get-Content $LogFile -Tail 3 | ForEach-Object { Write-Host "  $_" } }
  Write-Host ''
  Write-Host 'What it sends:'
  Get-Report $config | ConvertTo-Json -Depth 5
  exit 0
}

if ($Once) {
  $result = Send-Report $config (Get-Report $config)
  Write-Host "Reported $($result.tasks) task(s)."
  exit 0
}

if ($Run) {
  Write-Log "reporter $Version started for $($config.machine)"
  $failing = $false
  while ($true) {
    try {
      # Read again each time: a new token or folder applies without a restart.
      $config = Read-Config
      $null = Send-Report $config (Get-Report $config)
      if ($failing) { Write-Log 'reporting again'; $failing = $false }
    } catch {
      if (-not $failing) { Write-Log "report failed: $(Get-Error $_)" }
      $failing = $true
    }
    Start-Sleep -Seconds 120
  }
}

Get-Help $PSCommandPath
