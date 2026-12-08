#Requires -Version 7
<#
.SYNOPSIS
Checks that a session extension staged by Enable-PrCanvasExtension.ps1 still matches the PR head.

.DESCRIPTION
Re-hashes every staged file against the state file, confirms the worktree HEAD is still
the recorded PR head, and reports whether the installed plugin copy is disabled. It
returns the extension ID and path that `extensions_manage inspect` must show for the
loaded provider. This script cannot see the running host; record the host's inspect
output (source, path, status, and log tail) as the live provenance evidence.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string] $StatePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$state = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
$problems = [Collections.Generic.List[string]]::new()

$headOutput = @(& git -C $state.worktreePath rev-parse HEAD 2>&1)
$head = $headOutput | Select-Object -First 1
if ($LASTEXITCODE -ne 0 -or "$head".Trim() -ne $state.headSha) {
    $problems.Add("Worktree HEAD '$head' is not the recorded PR head $($state.headSha).")
}

foreach ($file in $state.files) {
    $path = Join-Path $state.destination $file.path
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        $problems.Add("Missing staged file $($file.path).")
        continue
    }
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) {
        $problems.Add("Staged file changed after loading: $($file.path).")
    }
}

$expected = @($state.files | ForEach-Object { $_.path }) + '.pr-test-provenance.json'
$extra = @(Get-ChildItem -LiteralPath $state.destination -Recurse -File -Force -ErrorAction SilentlyContinue |
    ForEach-Object { [IO.Path]::GetRelativePath($state.destination, $_.FullName).Replace('\', '/') } |
    Where-Object { $expected -notcontains $_ })
foreach ($path in $extra) { $problems.Add("Unexpected file in staged extension: $path.") }

$installedDisabled = $false
if (Test-Path -LiteralPath $state.settingsPath -PathType Leaf) {
    $settings = Get-Content -LiteralPath $state.settingsPath -Raw | ConvertFrom-Json -AsHashtable
    $installedDisabled = $settings.Contains('extensions') -and
        $settings['extensions'] -is [Collections.IDictionary] -and
        $settings['extensions'].Contains('disabledExtensions') -and
        @($settings['extensions']['disabledExtensions']) -contains $state.installedExtensionId
}
if (-not $installedDisabled) {
    $problems.Add("$($state.installedExtensionId) is not disabled; its tools will clash with the PR copy.")
}

[pscustomobject]@{
    passed = $problems.Count -eq 0
    problems = @($problems)
    pullRequest = $state.pullRequest
    headSha = $state.headSha
    sessionId = $state.sessionId
    expectedExtensionId = $state.sessionExtensionId
    expectedPath = $state.destination
    installedExtensionId = $state.installedExtensionId
    installedExtensionDisabled = $installedDisabled
    hostChecks = @(
        "extensions_manage inspect '$($state.sessionExtensionId)' shows status running and path $($state.destination).",
        "extensions_manage list does not show '$($state.installedExtensionId)' running.",
        "Open the canvas with extensionId '$($state.sessionExtensionId)'."
    )
}
