#Requires -Version 7
<#
.SYNOPSIS
Loads a PR's canvas extension into one Copilot session in place of the installed plugin copy.

.DESCRIPTION
Copies the tracked files of extensions/<ExtensionName> from a clean PR test worktree
(created by Initialize-PrTest.ps1) into <CopilotHome>/session-state/<SessionId>/extensions/
<ExtensionName>-pr<N>. Git symlinks, such as the shared canvas theme and icons, are
resolved to their tracked targets so Windows placeholder files are never copied. Every
copied file is checked against the PR head blob.

Unless -KeepInstalledExtension is set, it also adds plugin:<PluginName>:<ExtensionName>
to extensions.disabledExtensions in <CopilotHome>/settings.json. The installed copy
registers the same tools, so the host refuses to start the PR copy while it runs. The
host reads that setting only when a session starts: restart or start the target session
after this script, then call extensions_reload and Test-PrCanvasExtension.ps1.

The setting is user-wide. Run Restore-PrCanvasExtension.ps1 with the returned state
path as soon as testing ends.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory)]
    [string] $WorktreePath,

    [Parameter(Mandatory)]
    [ValidatePattern('^[a-z0-9][a-z0-9-]*$')]
    [string] $ExtensionName,

    [Parameter(Mandatory)]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]*$')]
    [string] $SessionId,

    [string] $CopilotHome = $(if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $HOME '.copilot' }),

    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]*$')]
    [string] $PluginName = 'aspire',

    [switch] $KeepInstalledExtension
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-Git {
    param([Parameter(Mandatory)][string[]] $ArgumentList)

    $output = & git @ArgumentList 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "git $($ArgumentList -join ' ') failed with exit code $LASTEXITCODE.`n$($output -join [Environment]::NewLine)"
    }
    return @($output | ForEach-Object { "$_" })
}

function Get-RelativeRepositoryPath {
    param([string] $BaseDirectory, [string] $Target)

    $parts = [Collections.Generic.List[string]]::new()
    foreach ($part in (($BaseDirectory + '/' + $Target) -split '/')) {
        if ($part -eq '' -or $part -eq '.') { continue }
        if ($part -eq '..') {
            if ($parts.Count -eq 0) { throw "Symlink target escapes the repository: $Target" }
            $parts.RemoveAt($parts.Count - 1)
            continue
        }
        $parts.Add($part)
    }
    return ($parts -join '/')
}

$worktree = (Resolve-Path -LiteralPath $WorktreePath).Path
$runRoot = Split-Path -Parent $worktree
$manifestPath = Join-Path $runRoot 'pr-test.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw "Missing setup manifest $manifestPath. Create the worktree with Initialize-PrTest.ps1 first."
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.repository -ne 'microsoft/aspire-skills' -or
    [IO.Path]::GetFullPath($manifest.worktreePath) -ne [IO.Path]::GetFullPath($worktree)) {
    throw 'The setup manifest does not identify this Aspire Skills test worktree.'
}

$head = (Invoke-Git @('-C', $worktree, 'rev-parse', 'HEAD') | Select-Object -First 1).Trim()
if ($head -ne $manifest.headSha) {
    throw "Worktree HEAD $head does not match the recorded PR head $($manifest.headSha)."
}

$sourceRoot = "extensions/$ExtensionName"
if (-not (Test-Path -LiteralPath (Join-Path $worktree "$sourceRoot/extension.mjs") -PathType Leaf)) {
    throw "The PR head has no $sourceRoot/extension.mjs."
}
$dirty = @(Invoke-Git @('-C', $worktree, 'status', '--porcelain', '--untracked-files=all', '--', $sourceRoot, 'assets/canvas') | Where-Object { $_ })
if ($dirty.Count -gt 0) {
    throw "Refusing to load modified extension sources:`n$($dirty -join [Environment]::NewLine)"
}

$copilotHomePath = [IO.Path]::GetFullPath($CopilotHome)
$sessionDirectory = Join-Path $copilotHomePath "session-state/$SessionId"
if (-not (Test-Path -LiteralPath $sessionDirectory -PathType Container)) {
    throw "No Copilot session state at $sessionDirectory. Start the target session first and pass its Copilot session ID."
}
$installationName = "$ExtensionName-pr$($manifest.pullRequest)"
$destination = Join-Path $sessionDirectory "extensions/$installationName"
if (Test-Path -LiteralPath $destination) {
    throw "A session extension already exists at $destination. Restore or remove it before loading again."
}

$files = [Collections.Generic.List[object]]::new()
foreach ($line in (Invoke-Git @('-C', $worktree, 'ls-files', '-s', '--', $sourceRoot))) {
    if ($line -notmatch '^(\d{6}) ([0-9a-f]{40,64}) \d\t(.+)$') { throw "Unexpected git ls-files output: $line" }
    $mode = $Matches[1]
    $blob = $Matches[2]
    $repositoryPath = $Matches[3]
    $relativePath = $repositoryPath.Substring($sourceRoot.Length + 1)
    $sourcePath = $repositoryPath
    if ($mode -eq '120000') {
        $target = (Invoke-Git @('-C', $worktree, 'cat-file', 'blob', $blob)) -join ''
        $sourcePath = Get-RelativeRepositoryPath ($repositoryPath.Substring(0, $repositoryPath.LastIndexOf('/'))) $target.Trim()
        $targetEntry = @(Invoke-Git @('-C', $worktree, 'ls-files', '-s', '--', $sourcePath))
        if ($targetEntry.Count -ne 1 -or $targetEntry[0] -notmatch '^(100644|100755) ([0-9a-f]{40,64}) ') {
            throw "Symlink $repositoryPath does not resolve to one tracked regular file: $sourcePath"
        }
        $blob = $Matches[2]
    }
    elseif ($mode -notin @('100644', '100755')) {
        throw "Unsupported tracked entry $repositoryPath with mode $mode."
    }

    $sourceFile = Join-Path $worktree $sourcePath
    $actualBlob = (Invoke-Git @('-C', $worktree, 'hash-object', '--', $sourcePath) | Select-Object -First 1).Trim()
    if ($actualBlob -ne $blob) {
        throw "$sourcePath on disk does not match the PR head blob."
    }
    $files.Add([pscustomobject]@{
        path = $relativePath
        source = $sourcePath
        gitBlob = $blob
        sourceFile = $sourceFile
    })
}

$installedExtensionId = "plugin:${PluginName}:$ExtensionName"
$sessionExtensionId = "session:${SessionId}:$installationName"
$settingsPath = Join-Path $copilotHomePath 'settings.json'
$statePath = Join-Path $runRoot "canvas-$installationName-$SessionId.json"
$settingsBackup = Join-Path $runRoot "settings-backup-$installationName-$SessionId.json"

if (-not $PSCmdlet.ShouldProcess($destination, "Load $sourceRoot at $head as session extension $sessionExtensionId")) {
    return
}

New-Item -ItemType Directory -Path $destination -Force | Out-Null
$copied = foreach ($file in $files) {
    $target = Join-Path $destination $file.path
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    Copy-Item -LiteralPath $file.sourceFile -Destination $target
    [pscustomobject]@{
        path = $file.path
        source = $file.source
        gitBlob = $file.gitBlob
        sha256 = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
    }
}

$provenance = [ordered]@{
    repository = $manifest.repository
    pullRequest = $manifest.pullRequest
    headSha = $head
    source = $sourceRoot
    worktreePath = $worktree
}
$provenance | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $destination '.pr-test-provenance.json')

$disabledInstalled = $false
if (-not $KeepInstalledExtension -and
    $PSCmdlet.ShouldProcess($settingsPath, "Add $installedExtensionId to extensions.disabledExtensions (user-wide)")) {
    $settings = if (Test-Path -LiteralPath $settingsPath -PathType Leaf) {
        Copy-Item -LiteralPath $settingsPath -Destination $settingsBackup -Force
        Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json -AsHashtable
    } else {
        [ordered]@{}
    }
    if (-not $settings.Contains('extensions') -or $settings['extensions'] -isnot [Collections.IDictionary]) {
        $settings['extensions'] = [ordered]@{}
    }
    $disabled = @(if ($settings['extensions'].Contains('disabledExtensions')) { $settings['extensions']['disabledExtensions'] })
    if ($disabled -notcontains $installedExtensionId) {
        $settings['extensions']['disabledExtensions'] = @($disabled + $installedExtensionId)
        $settings | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $settingsPath
        $disabledInstalled = $true
    }
}

$state = [ordered]@{
    repository = $manifest.repository
    pullRequest = $manifest.pullRequest
    headSha = $head
    worktreePath = $worktree
    extensionName = $ExtensionName
    installationName = $installationName
    sessionId = $SessionId
    copilotHome = $copilotHomePath
    sessionExtensionId = $sessionExtensionId
    installedExtensionId = $installedExtensionId
    destination = $destination
    settingsPath = $settingsPath
    addedDisabledExtension = $disabledInstalled
    settingsBackup = if (Test-Path -LiteralPath $settingsBackup) { $settingsBackup } else { $null }
    createdAtUtc = [DateTime]::UtcNow.ToString('o')
    files = @($copied)
}
$state | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $statePath

[pscustomobject]@{
    statePath = $statePath
    sessionExtensionId = $sessionExtensionId
    installedExtensionId = $installedExtensionId
    destination = $destination
    headSha = $head
    fileCount = @($copied).Count
    addedDisabledExtension = $disabledInstalled
    nextSteps = @(
        'Restart the target session (or start it now if it has not run a turn) so the disabled installed copy stays stopped.',
        'In that session, call extensions_reload, then run Test-PrCanvasExtension.ps1 -StatePath <statePath>.',
        "Open the canvas with extensionId '$sessionExtensionId'.",
        'When done, run Restore-PrCanvasExtension.ps1 -StatePath <statePath>.'
    )
}
