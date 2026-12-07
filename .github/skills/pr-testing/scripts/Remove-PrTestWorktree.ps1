[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory)]
    [string] $WorktreePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory)]
        [string] $FilePath,

        [Parameter(Mandatory)]
        [string[]] $ArgumentList
    )

    $output = & $FilePath @ArgumentList 2>&1
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "$FilePath $($ArgumentList -join ' ') failed with exit code $exitCode.`n$($output -join [Environment]::NewLine)"
    }

    return $output
}

function Resolve-DirectoryPath {
    param([string] $Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        return [IO.Path]::GetFullPath($Path)
    }

    $previous = [Environment]::CurrentDirectory
    try {
        [Environment]::CurrentDirectory = (Resolve-Path -LiteralPath $Path).Path
        return [Environment]::CurrentDirectory
    }
    finally {
        [Environment]::CurrentDirectory = $previous
    }
}

$worktreePath = if (Test-Path -LiteralPath $WorktreePath) {
    Resolve-DirectoryPath $WorktreePath
} else {
    Join-Path (Resolve-DirectoryPath (Split-Path -Parent $WorktreePath)) (Split-Path -Leaf $WorktreePath)
}
$tempRoot = Resolve-DirectoryPath (Join-Path ([IO.Path]::GetTempPath()) 'aspire-skills-pr-testing')
$tempRootPrefix = $tempRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
if (-not $worktreePath.StartsWith($tempRootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to remove a worktree outside the expected temporary test directory: $worktreePath"
}

$runRoot = Split-Path -Parent $worktreePath
$runName = Split-Path -Leaf $runRoot
if ((Split-Path -Leaf $worktreePath) -ne 'source' -or
    (Split-Path -Parent $runRoot) -ne $tempRoot -or
    $runName -notmatch '^pr-\d+-[0-9a-f]{12}(?:-[0-9a-f]{32})?$') {
    throw "Refusing to remove a path that does not match the setup directory layout: $worktreePath"
}
$manifestPath = Join-Path $runRoot 'pr-test.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw "Refusing cleanup because the setup manifest is missing: $manifestPath"
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$recordedPath = if (Test-Path -LiteralPath $manifest.worktreePath) {
    Resolve-DirectoryPath $manifest.worktreePath
} else {
    Join-Path (Resolve-DirectoryPath (Split-Path -Parent $manifest.worktreePath)) (Split-Path -Leaf $manifest.worktreePath)
}
if ($manifest.repository -ne 'microsoft/aspire-skills' -or
    $recordedPath -ne $worktreePath) {
    throw 'The setup manifest does not identify this Aspire Skills test worktree.'
}

$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))

$worktrees = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $repositoryRoot, 'worktree', 'list', '--porcelain'
)
$registered = $false
foreach ($line in $worktrees) {
    if ($line -match '^worktree (.+)$' -and (Resolve-DirectoryPath $Matches[1]) -eq $worktreePath) {
        $registered = $true
        break
    }
}

if ($registered) {
    $resolvedRoot = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
        '-C', $worktreePath, 'rev-parse', '--show-toplevel'
    ) | Select-Object -First 1).Trim()
    if ((Resolve-DirectoryPath $resolvedRoot) -ne $worktreePath) {
        throw "The resolved Git worktree root does not match the requested path: $resolvedRoot"
    }

    $dirtyState = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
        '-C', $worktreePath, 'status', '--porcelain', '--untracked-files=all'
    )
    $dirtyLines = @($dirtyState | Where-Object { $_ })
    if ($dirtyLines.Count -gt 0) {
        throw "Refusing to remove a worktree with changes. Review or preserve these files first:`n$($dirtyState -join [Environment]::NewLine)"
    }
    $ignoredFiles = @(Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
        '-C', $worktreePath, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory'
    ))
    if ($ignoredFiles.Count -gt 0) {
        throw "Refusing to delete ignored files or directories. Review them first:`n$($ignoredFiles -join [Environment]::NewLine)"
    }
}
elseif (Test-Path -LiteralPath $worktreePath) {
    $remainingEntries = @(Get-ChildItem -LiteralPath $worktreePath -Force)
    if ($remainingEntries.Count -gt 0) {
        throw "The directory is no longer a registered worktree and still contains files; inspect it manually: $worktreePath"
    }
}

if (-not $PSCmdlet.ShouldProcess($worktreePath, 'Remove the clean disposable PR test worktree')) {
    return
}

if ($registered) {
    $removeOutput = & git -C $repositoryRoot worktree remove $worktreePath 2>&1
    $removeExitCode = $LASTEXITCODE
    if ($removeExitCode -ne 0) {
        $remainingWorktrees = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
            '-C', $repositoryRoot, 'worktree', 'list', '--porcelain'
        )
        $stillRegistered = $false
        foreach ($line in $remainingWorktrees) {
            if ($line -match '^worktree (.+)$' -and (Resolve-DirectoryPath $Matches[1]) -eq $worktreePath) {
                $stillRegistered = $true
                break
            }
        }

        if ($stillRegistered) {
            throw "git worktree remove failed with exit code $removeExitCode.`n$($removeOutput -join [Environment]::NewLine)"
        }
    }
}

if (Test-Path -LiteralPath $worktreePath) {
    $remainingEntries = @(Get-ChildItem -LiteralPath $worktreePath -Force)
    if ($remainingEntries.Count -gt 0) {
        throw "Worktree metadata was removed, but the directory still contains files; inspect it manually: $worktreePath"
    }
    Remove-Item -LiteralPath $worktreePath
}

Remove-Item -LiteralPath $manifestPath
if ((Get-ChildItem -LiteralPath $runRoot -Force | Measure-Object).Count -eq 0) {
    Remove-Item -LiteralPath $runRoot
}

[pscustomobject]@{
    removedWorktree = $worktreePath
    preservedTestDirectory = if (Test-Path -LiteralPath $runRoot) { $runRoot } else { $null }
}
