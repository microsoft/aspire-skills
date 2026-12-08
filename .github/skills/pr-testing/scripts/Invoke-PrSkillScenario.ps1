[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory)]
    [string] $WorktreePath,

    [Parameter(Mandatory)]
    [string] $HeadSha,

    [Parameter(Mandatory)]
    [string] $ScenarioId,

    [Parameter(Mandatory)]
    [string] $Prompt,

    [string[]] $FollowUpPrompt = @(),

    [string[]] $ExpectedSkillName = @(),

    [string[]] $DisallowedSkillName = @(),

    [string] $FixturePath,

    [string] $Model,

    [string[]] $AllowTool = @(),

    [string[]] $DenyTool = @(),

    [switch] $AllowAllTools,

    [ValidateRange(30, 7200)]
    [int] $TimeoutSeconds = 900,

    [string] $CopilotExecutable = 'copilot'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (Get-Variable PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}

if ($HeadSha -notmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
    throw 'HeadSha must be a full Git commit SHA.'
}
if ($ScenarioId -notmatch '^[a-z0-9][a-z0-9-]*$') {
    throw 'ScenarioId must be lowercase letters, digits, and hyphens.'
}
foreach ($name in @($ExpectedSkillName) + @($DisallowedSkillName)) {
    if ($name -notmatch '^[a-z0-9][a-z0-9-]*$') {
        throw "Invalid skill name: $name"
    }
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

function Get-LongPath {
    param([Parameter(Mandatory)] [string] $Path)

    $full = [IO.Path]::GetFullPath($Path)
    $root = [IO.Path]::GetPathRoot($full)
    $current = $root
    foreach ($segment in $full.Substring($root.Length).Split([IO.Path]::DirectorySeparatorChar, [StringSplitOptions]::RemoveEmptyEntries)) {
        $match = if (Test-Path -LiteralPath $current -PathType Container) {
            [IO.DirectoryInfo]::new($current).GetFileSystemInfos($segment) | Select-Object -First 1
        }
        $current = Join-Path $current $(if ($match) { $match.Name } else { $segment })
    }
    return $current
}

$worktreePath = Get-LongPath (Resolve-Path $WorktreePath).Path
$actualHead = (Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $worktreePath, 'rev-parse', 'HEAD'
) | Select-Object -First 1).Trim()
if ($actualHead -ne $HeadSha) {
    throw "Worktree HEAD is $actualHead, not the required PR head $HeadSha."
}
$skillsRoot = Join-Path $worktreePath 'skills'
if (-not (Test-Path -LiteralPath $skillsRoot -PathType Container)) {
    throw "The PR worktree has no skills directory: $skillsRoot"
}
foreach ($name in $ExpectedSkillName) {
    if (-not (Test-Path -LiteralPath (Join-Path (Join-Path $skillsRoot $name) 'SKILL.md') -PathType Leaf)) {
        throw "Expected skill '$name' does not exist at the PR head."
    }
}
if ($FixturePath -and -not (Test-Path -LiteralPath $FixturePath -PathType Container)) {
    throw "Fixture directory not found: $FixturePath"
}

$manifestPath = Join-Path (Split-Path -Parent $worktreePath) 'pr-test.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw 'Live skill scenarios require the PR test manifest from Initialize-PrTest.ps1 to verify the head repository.'
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if (-not $manifest.PSObject.Properties['headRepository'] -or
    $manifest.headRepository -ne 'microsoft/aspire-skills' -or
    $manifest.repository -ne 'microsoft/aspire-skills' -or
    $manifest.headSha -ne $HeadSha -or
    (Get-LongPath (Resolve-Path -LiteralPath $manifest.worktreePath).Path) -ne $worktreePath) {
    throw 'Live skill scenarios require a matching same-repository PR test manifest. Do not pass credentials to fork code.'
}

if (-not (Get-Command $CopilotExecutable -ErrorAction SilentlyContinue)) {
    throw "Copilot CLI executable not found: $CopilotExecutable"
}
$copilotPath = (Get-Command $CopilotExecutable).Source

$turns = @($Prompt) + @($FollowUpPrompt)
if ($WhatIfPreference) {
    Write-Output "What if: Run billed live scenario '$ScenarioId' ($($turns.Count) turn(s)) against skills at $HeadSha."
    return
}
if (-not $env:COPILOT_GITHUB_TOKEN) {
    throw 'COPILOT_GITHUB_TOKEN must be set for the isolated Copilot CLI. Never provide credentials to untrusted PR code.'
}
if (-not $PSCmdlet.ShouldProcess(
    "scenario $ScenarioId on PR head $HeadSha",
    'Run billed live Copilot CLI skill scenario'
)) {
    return
}

$testRoot = Join-Path ([IO.Path]::GetTempPath()) "aspire-skills-pr-testing\scenario-$ScenarioId-$([guid]::NewGuid().ToString('N'))"
$copilotHome = Join-Path $testRoot 'copilot-home'
$fixture = Join-Path $testRoot 'fixture'
$evidence = Join-Path $testRoot 'evidence'
$null = New-Item -ItemType Directory -Path $copilotHome, $fixture, $evidence -Force

if ($FixturePath) {
    Get-ChildItem -LiteralPath $FixturePath -Force |
        Where-Object { $_.Name -notin @('.git', 'node_modules') } |
        Copy-Item -Destination $fixture -Recurse -Force
}
$gitIdentity = @('-c', 'user.name=pr-testing', '-c', 'user.email=pr-testing@example.invalid', '-c', 'commit.gpgsign=false')
$null = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @('-C', $fixture, 'init', '--quiet')
$null = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @('-C', $fixture, 'add', '-A')
$null = Invoke-CheckedCommand -FilePath 'git' -ArgumentList (@('-C', $fixture) + $gitIdentity + @(
    'commit', '--quiet', '--allow-empty', '-m', 'Fixture baseline'
))

$alwaysDenied = @(
    'shell(git push)', 'shell(gh:*)', 'shell(az:*)', 'shell(azd:*)',
    'shell(aspire deploy)', 'shell(aspire publish)', 'shell(aspire do)'
)
$transcripts = @()
$sessionId = $null
$exitCodes = @()
for ($index = 0; $index -lt $turns.Count; $index++) {
    $psi = [Diagnostics.ProcessStartInfo]::new($copilotPath)
    $psi.WorkingDirectory = $fixture
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.Environment['COPILOT_HOME'] = $copilotHome
    $psi.Environment['COPILOT_PLUGIN_DIR_ONLY'] = 'true'
    $psi.Environment['COPILOT_SKILLS_DIRS'] = $skillsRoot
    $psi.Environment['COPILOT_AUTO_UPDATE'] = 'false'
    $psi.Environment['COPILOT_GITHUB_TOKEN'] = $env:COPILOT_GITHUB_TOKEN

    $argumentList = [Collections.Generic.List[string]]::new()
    if ($sessionId) {
        $argumentList.Add("--resume=$sessionId")
    }
    foreach ($argument in @(
        '-p', $turns[$index], '--output-format', 'json', '--no-custom-instructions',
        '--disable-builtin-mcps', '--no-auto-update',
        '--usage-output-file', (Join-Path $evidence "usage-$index.json")
    )) {
        $argumentList.Add($argument)
    }
    if ($Model) {
        $argumentList.Add('--model')
        $argumentList.Add($Model)
    }
    if ($AllowAllTools) {
        $argumentList.Add('--allow-all-tools')
    }
    foreach ($rule in $AllowTool) {
        $argumentList.Add("--allow-tool=$rule")
    }
    foreach ($rule in @($alwaysDenied) + @($DenyTool)) {
        $argumentList.Add("--deny-tool=$rule")
    }
    foreach ($argument in $argumentList) {
        $psi.ArgumentList.Add($argument)
    }

    $process = [Diagnostics.Process]::Start($psi)
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
        $process.Kill($true)
        $process.WaitForExit()
        $exitCodes += 'timeout'
    }
    else {
        $exitCodes += $process.ExitCode
    }
    $transcript = Join-Path $evidence "turn-$index.jsonl"
    Set-Content -LiteralPath $transcript -Value $stdoutTask.Result -Encoding utf8
    Set-Content -LiteralPath (Join-Path $evidence "turn-$index.stderr.txt") -Value $stderrTask.Result -Encoding utf8
    $transcripts += $transcript

    $result = $stdoutTask.Result -split "`r?`n" |
        Where-Object { $_ -match '"type":"result"' } |
        Select-Object -Last 1
    $sessions = @(Get-ChildItem -LiteralPath (Join-Path $copilotHome 'session-state') -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' })
    $sessionId = if ($result) { ($result | ConvertFrom-Json).sessionId } elseif ($sessions.Count -eq 1) { $sessions[0].Name } else { $null }
    if ($exitCodes[-1] -ne 0 -or -not $sessionId) {
        break
    }
}

$null = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @('-C', $fixture, 'add', '-A')
$fixtureChanges = @(Invoke-CheckedCommand -FilePath 'git' -ArgumentList @(
    '-C', $fixture, 'diff', '--cached', '--name-status'
))
$patch = Invoke-CheckedCommand -FilePath 'git' -ArgumentList @('-C', $fixture, 'diff', '--cached')
Set-Content -LiteralPath (Join-Path $evidence 'fixture.patch') -Value $patch -Encoding utf8

$redactable = @(Get-ChildItem -LiteralPath $evidence -File) +
    @(Get-ChildItem -LiteralPath (Join-Path $copilotHome 'session-state') -Filter 'events.jsonl' -Recurse -ErrorAction SilentlyContinue)
foreach ($file in $redactable) {
    $text = Get-Content -LiteralPath $file.FullName -Raw
    if ($text -and $text.Contains($env:COPILOT_GITHUB_TOKEN)) {
        Set-Content -LiteralPath $file.FullName -Value $text.Replace($env:COPILOT_GITHUB_TOKEN, '***') -Encoding utf8 -NoNewline
    }
}

$invoked = @()
$tools = @()
foreach ($events in Get-ChildItem -LiteralPath (Join-Path $copilotHome 'session-state') -Filter 'events.jsonl' -Recurse -ErrorAction SilentlyContinue) {
    foreach ($line in Get-Content -LiteralPath $events.FullName) {
        if ($line -notmatch '"type":"(skill\.invoked|tool\.execution_start)"') {
            continue
        }
        $event = $line | ConvertFrom-Json
        if ($event.type -eq 'skill.invoked') {
            $path = Get-LongPath $event.data.path
            $invoked += [pscustomobject]@{
                name = $event.data.name
                path = $path
                fromPrHead = $path.StartsWith($skillsRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
            }
        }
        else {
            $arguments = $event.data.PSObject.Properties['arguments']
            $detail = if ($arguments -and $arguments.Value -and $arguments.Value.PSObject.Properties['command']) { $arguments.Value.command } else { $null }
            $tools += [pscustomobject]@{ tool = $event.data.toolName; command = $detail }
        }
    }
}

$finalMessage = $null
foreach ($transcript in $transcripts) {
    foreach ($line in Get-Content -LiteralPath $transcript) {
        if ($line -match '"type":"assistant\.message"') {
            $data = ($line | ConvertFrom-Json).data
            $content = if ($data.PSObject.Properties['content']) { $data.content } else { $null }
            if ($content) {
                $finalMessage = $content
            }
        }
    }
}

$missing = @($ExpectedSkillName | Where-Object { $_ -notin @($invoked | Where-Object fromPrHead | ForEach-Object name) })
$disallowed = @($invoked | Where-Object { $_.name -in $DisallowedSkillName } | ForEach-Object name)
$foreign = @($invoked | Where-Object { -not $_.fromPrHead } | ForEach-Object path)

$summary = [pscustomobject]@{
    scenarioId = $ScenarioId
    headSha = $HeadSha
    skillsRoot = $skillsRoot
    exitCodes = $exitCodes
    turnsCompleted = $transcripts.Count
    invokedSkills = $invoked
    missingExpectedSkills = $missing
    disallowedSkillsInvoked = $disallowed
    skillsFromOutsidePrHead = $foreign
    activationVerified = ($missing.Count -eq 0 -and $disallowed.Count -eq 0 -and $foreign.Count -eq 0)
    toolCalls = $tools
    fixtureChanges = $fixtureChanges
    finalMessage = $finalMessage
    testDirectory = $testRoot
    evidenceDirectory = $evidence
}
$summary | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $evidence 'summary.json') -Encoding utf8
$summary
