#Requires -Version 7
<#
.SYNOPSIS
Undoes Enable-PrCanvasExtension.ps1: re-enables the installed copy and removes the staged PR copy.

.DESCRIPTION
Removes only the disabledExtensions entry that the enable script added, so later
settings edits are preserved. Then deletes the staged session extension directory
after confirming it is the one recorded in the state file. Restart the session (or
start a new one) afterwards so the installed copy runs again.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory)]
    [string] $StatePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$state = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
$extensionsRoot = [IO.Path]::GetFullPath((Join-Path $state.copilotHome "session-state/$($state.sessionId)/extensions"))
$destination = [IO.Path]::GetFullPath($state.destination)
if ((Split-Path -Parent $destination) -ne $extensionsRoot -or
    (Split-Path -Leaf $destination) -ne $state.installationName) {
    throw "Refusing to remove an unexpected path: $destination"
}

$restoredSetting = $false
if ($state.addedDisabledExtension -and (Test-Path -LiteralPath $state.settingsPath -PathType Leaf)) {
    $settings = Get-Content -LiteralPath $state.settingsPath -Raw | ConvertFrom-Json -AsHashtable
    $extensions = if ($settings.Contains('extensions')) { $settings['extensions'] }
    if ($extensions -is [Collections.IDictionary] -and $extensions.Contains('disabledExtensions')) {
        $disabled = @($extensions['disabledExtensions'])
        if ($disabled -contains $state.installedExtensionId -and
            $PSCmdlet.ShouldProcess($state.settingsPath, "Remove $($state.installedExtensionId) from extensions.disabledExtensions")) {
            $extensions['disabledExtensions'] = @($disabled | Where-Object { $_ -ne $state.installedExtensionId })
            $settings | ConvertTo-Json -Depth 100 | Set-Content -LiteralPath $state.settingsPath
            $restoredSetting = $true
        }
    }
}

$removed = $false
if ((Test-Path -LiteralPath $destination) -and
    $PSCmdlet.ShouldProcess($destination, 'Remove the staged PR session extension')) {
    Remove-Item -LiteralPath $destination -Recurse -Force
    $removed = $true
}

$stillDisabled = $false
if (Test-Path -LiteralPath $state.settingsPath -PathType Leaf) {
    $settings = Get-Content -LiteralPath $state.settingsPath -Raw | ConvertFrom-Json -AsHashtable
    $stillDisabled = $settings.Contains('extensions') -and
        $settings['extensions'] -is [Collections.IDictionary] -and
        $settings['extensions'].Contains('disabledExtensions') -and
        @($settings['extensions']['disabledExtensions']) -contains $state.installedExtensionId
}

if ($restoredSetting -and $removed -and -not $WhatIfPreference) {
    Remove-Item -LiteralPath $StatePath
    if ($state.settingsBackup -and (Test-Path -LiteralPath $state.settingsBackup)) {
        Remove-Item -LiteralPath $state.settingsBackup
    }
}
elseif (-not $state.addedDisabledExtension -and $removed -and -not $WhatIfPreference) {
    Remove-Item -LiteralPath $StatePath
}

[pscustomobject]@{
    removedExtension = if ($removed) { $destination } else { $null }
    reenabledInstalledExtension = $restoredSetting
    installedExtensionStillDisabled = $stillDisabled
    note = if ($stillDisabled) {
        "$($state.installedExtensionId) is still disabled. It was disabled before this test or by another edit; leave it or remove it deliberately."
    } else {
        'Restart the session or start a new one so the installed extension runs again.'
    }
}
