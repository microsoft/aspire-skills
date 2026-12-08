[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory)]
    [string] $PullRequest,

    [string] $RepositoryPath = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path,

    [string] $Remote = 'origin'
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

if ($PullRequest -match '^https://github\.com/microsoft/aspire-skills/pull/(\d+)(?:/|$)') {
    $pullRequestNumber = $Matches[1]
}
elseif ($PullRequest -match '^\d+$') {
    $pullRequestNumber = $PullRequest
}
else {
    throw 'Pass a PR number or URL from github.com/microsoft/aspire-skills.'
}

$repositoryPath = (Resolve-Path $RepositoryPath).Path
$repositoryRoot = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @('-C', $repositoryPath, 'rev-parse', '--show-toplevel') | Select-Object -First 1).Trim()
$repositoryRoot = (Resolve-Path $repositoryRoot).Path

$prJson = Invoke-CheckedCommand -FilePath 'gh' -ArgumentList @(
    'pr', 'view', $pullRequestNumber,
    '--repo', 'microsoft/aspire-skills',
    '--json', 'number,title,url,baseRefName,headRefName,headRefOid,headRepository'
)
$pr = ($prJson -join [Environment]::NewLine) | ConvertFrom-Json
if ($pr.headRefOid -notmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
    throw "GitHub returned an invalid head SHA for PR #$pullRequestNumber."
}

$changedFiles = Invoke-CheckedCommand -FilePath 'gh' -ArgumentList @(
    'api', '--paginate', "repos/microsoft/aspire-skills/pulls/$pullRequestNumber/files?per_page=100",
    '--jq', '.[].filename'
) | ForEach-Object { "$_".Trim() } | Where-Object { $_ }

$shortSha = $pr.headRefOid.Substring(0, 12)
$runRoot = Join-Path ([IO.Path]::GetTempPath()) "aspire-skills-pr-testing\pr-$pullRequestNumber-$shortSha-$([guid]::NewGuid().ToString('N'))"
$worktreePath = Join-Path $runRoot 'source'
if (Test-Path $runRoot) {
    throw "Test directory already exists. Inspect it before reuse or cleanup: $runRoot"
}

if (-not $PSCmdlet.ShouldProcess($worktreePath, "Fetch PR #$pullRequestNumber at $($pr.headRefOid) and create a detached test worktree")) {
    return
}

$fetchRef = "refs/copilot/pr-testing/$([guid]::NewGuid().ToString('N'))"
$null = New-Item -ItemType Directory -Path $runRoot
try {
    $null = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
        '-C', $repositoryRoot, 'fetch', '--no-tags', $Remote,
        "+refs/pull/$pullRequestNumber/head:$fetchRef"
    )
    $fetchedSha = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
        '-C', $repositoryRoot, 'rev-parse', $fetchRef
    ) | Select-Object -First 1).Trim()
    if ($fetchedSha -ne $pr.headRefOid) {
        throw "PR head moved during setup. GitHub reported $($pr.headRefOid), but the fetched ref is $fetchedSha. Rerun setup."
    }

    $null = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
        '-C', $repositoryRoot, 'worktree', 'add', '--detach', $worktreePath, $fetchRef
    )
}
catch {
    throw "PR worktree setup failed. Inspect the temporary directory before removing it: $runRoot`n$_"
}
finally {
    $refRemoval = & git -C $repositoryRoot update-ref -d $fetchRef 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Unable to remove temporary Git ref $fetchRef`: $($refRemoval -join ' ')"
    }
}

$actualHead = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $worktreePath, 'rev-parse', 'HEAD'
) | Select-Object -First 1).Trim()
if ($actualHead -ne $pr.headRefOid) {
    throw "Created worktree is at $actualHead instead of the recorded PR head $($pr.headRefOid)."
}

$nodeVersion = $null
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCommand) {
    $nodeVersion = (& node --version 2>&1 | Select-Object -First 1).Trim()
    if ($nodeVersion -match '^v(\d+)\.') {
        if ([int]$Matches[1] -lt 22) {
            Write-Warning "Node.js $nodeVersion is older than the repository's required Node.js 22."
        }
        if ($nodeVersion -match '-') {
            Write-Warning "Node.js $nodeVersion is a prerelease; repository CI uses stable Node.js 22."
        }
    }
    else {
        $nodeVersion = "unrecognized: $nodeVersion"
    }
}
else {
    Write-Warning 'Node.js was not found on PATH.'
}

$sourceSymlinkEntries = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $worktreePath, 'ls-files', '-s', '--', '.github/plugins/aspire-skills', 'extensions'
)
$symlinkProblems = @()
foreach ($entry in $sourceSymlinkEntries) {
    if ($entry -match '^120000\s+\w+\s+\d+\t(.+)$') {
        $relativePath = $Matches[1]
        $localPath = Join-Path $worktreePath ($relativePath -replace '/', [IO.Path]::DirectorySeparatorChar)
        if (-not (Test-Path -LiteralPath $localPath)) {
            $symlinkProblems += "$relativePath (missing from filesystem)"
            continue
        }

        $item = Get-Item -LiteralPath $localPath -Force
        $linkTypeProperty = $item.PSObject.Properties['LinkType']
        if (-not $linkTypeProperty -or $linkTypeProperty.Value -ne 'SymbolicLink') {
            $symlinkProblems += "$relativePath (Git symlink checked out as a non-symlink)"
        }
    }
}

if ($symlinkProblems.Count -gt 0) {
    $examples = @($symlinkProblems | Select-Object -First 5)
    Write-Warning "Found $($symlinkProblems.Count) source symlink checkout issue(s). Do not load the plugin mirror from this checkout. Invoke-PrSkillScenario.ps1 loads canonical skills/, and Enable-PrCanvasExtension.ps1 resolves extension symlinks from Git, so both are unaffected. Examples: $($examples -join '; '). See pr-test.json for the full list."
}

$manifest = [ordered]@{
    repository = 'microsoft/aspire-skills'
    pullRequest = [int]$pullRequestNumber
    title = $pr.title
    url = $pr.url
    base = $pr.baseRefName
    headBranch = $pr.headRefName
    headRepository = if ($null -ne $pr.headRepository) { $pr.headRepository.nameWithOwner } else { $null }
    headSha = $pr.headRefOid
    gitRepositoryRoot = $repositoryRoot
    worktreePath = $worktreePath
    nodeVersion = $nodeVersion
    symlinkProblems = $symlinkProblems
    changedFiles = @($changedFiles)
    createdAtUtc = [DateTime]::UtcNow.ToString('o')
}
$manifestPath = Join-Path $runRoot 'pr-test.json'
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

[pscustomobject]$manifest
