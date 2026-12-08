[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory)]
    [string] $WorktreePath,

    [Parameter(Mandatory)]
    [string] $HeadSha,

    [Parameter(Mandatory)]
    [string] $ExpectedSkillName,

    [Parameter(Mandatory)]
    [string[]] $EvalSpec,

    [string] $VallyExecutable,

    [switch] $InstallVally,

    [switch] $AllowRemoteForVallyInstall,

    [switch] $RunModelEvals
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (Get-Variable PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}

if ($HeadSha -notmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
    throw 'HeadSha must be a full Git commit SHA.'
}
if ($ExpectedSkillName -notmatch '^[a-z0-9][a-z0-9-]*$') {
    throw 'ExpectedSkillName must be a valid skill directory name.'
}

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

$worktreePath = (Resolve-Path $WorktreePath).Path
$actualHead = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $worktreePath, 'rev-parse', 'HEAD'
) | Select-Object -First 1).Trim()
if ($actualHead -ne $HeadSha) {
    throw "Worktree HEAD is $actualHead, not the required PR head $HeadSha."
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw 'Node.js 22 or later was not found on PATH.'
}
$nodeVersion = (& node --version 2>&1 | Select-Object -First 1).Trim()
if ($nodeVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
    throw "Node.js 22 or later is required; found '$nodeVersion'."
}
if ($nodeVersion -match '-') {
    Write-Warning "Node.js $nodeVersion is a prerelease; repository CI uses stable Node.js 22. Report it as an environment difference."
}

$npm = Get-Command npm -ErrorAction SilentlyContinue
if ($InstallVally -and -not $npm) {
    throw 'npm was not found on PATH; install Node.js 22 or later before running this helper.'
}
if ($AllowRemoteForVallyInstall -and -not $InstallVally) {
    throw '-AllowRemoteForVallyInstall requires -InstallVally.'
}
if ($InstallVally -and $VallyExecutable) {
    throw 'Use either -InstallVally or -VallyExecutable, not both.'
}
if (-not $InstallVally -and -not $VallyExecutable) {
    throw 'Pass -VallyExecutable or explicitly opt into an isolated install with -InstallVally.'
}

$repositoryRoot = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $worktreePath, 'rev-parse', '--show-toplevel'
) | Select-Object -First 1).Trim()
$repositoryRoot = (Resolve-Path $repositoryRoot).Path
$trackedChanges = @(Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $repositoryRoot, 'status', '--porcelain', '--untracked-files=all'
))
if ($trackedChanges.Count -gt 0) {
    throw "The PR worktree has changes or untracked files; inspect and preserve them before testing:`n$($trackedChanges -join [Environment]::NewLine)"
}

$resolvedSpecs = @()
foreach ($spec in $EvalSpec) {
    $skillEvalRoot = Join-Path (Join-Path (Join-Path $repositoryRoot 'skills') $ExpectedSkillName) 'evals'
    $specPath = [IO.Path]::GetFullPath((Join-Path $repositoryRoot $spec))
    $rootPrefix = $skillEvalRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $specPath.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase) -or
        [IO.Path]::GetFileName($specPath) -ne 'eval.yaml') {
        throw "Eval specs must be eval.yaml files under the named skill's evals directory: $spec"
    }
    if (-not (Test-Path -LiteralPath $specPath -PathType Leaf)) {
        throw "Eval spec not found in the pinned worktree: $specPath"
    }
    $resolvedSpecs += $specPath
}

if ($WhatIfPreference) {
    Write-Output "What if: Lint $ExpectedSkillName at $HeadSha$(if ($RunModelEvals) { ' and run billed model-backed evals' })."
    return
}
if ($RunModelEvals) {
    $manifestPath = Join-Path (Split-Path -Parent $worktreePath) 'pr-test.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw 'Model evals require the PR test manifest from Initialize-PrTest.ps1 to verify the head repository.'
    }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if (-not $manifest.PSObject.Properties['headRepository'] -or
        $manifest.headRepository -ne 'microsoft/aspire-skills' -or
        $manifest.repository -ne 'microsoft/aspire-skills' -or
        $manifest.headSha -ne $HeadSha -or
        (Resolve-Path -LiteralPath $manifest.worktreePath).Path -ne $worktreePath) {
        throw 'Model evals require a matching same-repository PR test manifest. Do not pass credentials to fork code.'
    }
}
if ($RunModelEvals -and -not $env:COPILOT_GITHUB_TOKEN) {
    throw 'COPILOT_GITHUB_TOKEN must be set for model evals and artifact redaction. Never provide credentials to untrusted PR code.'
}
if ($RunModelEvals -and -not $PSCmdlet.ShouldProcess(
    "$ExpectedSkillName on PR head $HeadSha",
    'Run billed model-backed Vally evals'
)) {
    return
}

$testRoot = Join-Path ([IO.Path]::GetTempPath()) "aspire-skills-pr-testing\eval-$([guid]::NewGuid().ToString('N'))"
$null = New-Item -ItemType Directory -Path $testRoot -Force
$resultsPath = Join-Path $testRoot 'results'
$null = New-Item -ItemType Directory -Path $resultsPath -Force

if ($InstallVally) {
    $toolsPath = Join-Path $testRoot 'tools'
    $npmArguments = @(
        'install', '--prefix', $toolsPath, '--ignore-scripts', '--no-audit', '--no-fund'
    )
    if ($AllowRemoteForVallyInstall) {
        $npmArguments += '--allow-remote=all'
    }
    $npmArguments += '@microsoft/vally-cli@0.16.0'
    $installOutput = & npm @npmArguments 2>&1
    $installExitCode = $LASTEXITCODE
    if ($installExitCode -ne 0) {
        if (-not $AllowRemoteForVallyInstall -and ($installOutput -join "`n") -match 'EALLOWREMOTE') {
            Write-Warning 'npm rejected a tarball served from a host other than the registry URL. If it is your feed''s backing host (npm view <package> dist.tarball), rerun with -AllowRemoteForVallyInstall.'
        }
        throw "Isolated Vally installation failed with exit code $installExitCode. Command: npm $($npmArguments -join ' ')`nNo persistent npm configuration was changed. Temporary directory: $testRoot`n$($installOutput -join [Environment]::NewLine)"
    }

    $executableName = if ($env:OS -eq 'Windows_NT') { 'vally.cmd' } else { 'vally' }
    $VallyExecutable = Join-Path (Join-Path (Join-Path $toolsPath 'node_modules') '.bin') $executableName
}
if (-not (Test-Path -LiteralPath $VallyExecutable -PathType Leaf)) {
    throw "Vally executable not found: $VallyExecutable"
}
$VallyExecutable = (Resolve-Path $VallyExecutable).Path

$vallyVersion = (Invoke-CheckedCommand -FilePath $VallyExecutable -ArgumentList @('--version') | Select-Object -First 1).Trim()
if ($vallyVersion -notmatch '(?<![0-9A-Za-z.+-])0\.16\.0(?![0-9A-Za-z.+-])') {
    throw "Expected pinned Vally 0.16.0, but found '$vallyVersion'."
}

$evalExitCode = $null
$integrityExitCode = $null
$redactionExitCode = $null
Push-Location -LiteralPath $repositoryRoot
try {
    Invoke-CheckedCommand -FilePath $VallyExecutable -ArgumentList @('lint', 'skills') | Write-Host
    foreach ($specPath in $resolvedSpecs) {
        Invoke-CheckedCommand -FilePath $VallyExecutable -ArgumentList @('lint', '--eval-spec', $specPath) | Write-Host
    }

    if ($RunModelEvals) {
        $evalArguments = @('eval')
        foreach ($specPath in $resolvedSpecs) {
            $evalArguments += @('--eval-spec', $specPath)
        }
        $evalArguments += @(
            '--tag', 'priority=p0,p1',
            '--runs', '1',
            '--max-retries', '2',
            '--require-pass',
            '--workers', '1',
            '--output-dir', (Join-Path $resultsPath $ExpectedSkillName)
        )

        & $VallyExecutable @evalArguments
        $evalExitCode = $LASTEXITCODE
        $checkScript = Join-Path (Join-Path $repositoryRoot 'scripts') 'check-eval-results.mjs'
        $redactScript = Join-Path (Join-Path $repositoryRoot 'scripts') 'redact-eval-artifacts.mjs'

        & node $checkScript $resultsPath $ExpectedSkillName
        $integrityExitCode = $LASTEXITCODE
        & node $redactScript $resultsPath
        $redactionExitCode = $LASTEXITCODE

        if ($evalExitCode -ne 0 -or $integrityExitCode -ne 0 -or $redactionExitCode -ne 0) {
            throw @"
Vally eval or post-processing failed.
Vally eval exit code: $evalExitCode
Result integrity exit code: $integrityExitCode
Artifact redaction exit code: $redactionExitCode
Results may contain sensitive data. Do not share them without successful redaction: $resultsPath
"@
        }
    }
}
catch {
    throw "Vally checks failed. Temporary directory: $testRoot`n$_"
}
finally {
    Pop-Location
}

[pscustomobject]@{
    worktreePath = $worktreePath
    headSha = $actualHead
    vallyVersion = $vallyVersion
    evalSpecs = $resolvedSpecs
    testDirectory = $testRoot
    modelEvalsRun = [bool]$RunModelEvals
    resultsPath = if ($RunModelEvals) { $resultsPath } else { $null }
    evalExitCode = $evalExitCode
    integrityExitCode = $integrityExitCode
    redactionExitCode = $redactionExitCode
}
