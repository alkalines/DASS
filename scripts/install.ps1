<#
DASS one-command installer bootstrap (Windows).

Run it with either of:
  irm https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.ps1 | iex
  pwsh scripts\install.ps1            (from a local checkout; Windows
                                       PowerShell uses powershell instead)

Cautious alternative: download this file first, read it, and only then run
it (for example: Invoke-WebRequest <url> -OutFile install.ps1, review it,
then run .\install.ps1). A local checkout run behaves the same way.

What this bootstrap does, before any build starts:
  1. Checks Bun (>= 1.3.0), Git, and Node (>= 22). It never installs them.
  2. Clones https://github.com/alkalines/DASS.git into the install
     directory when absent, or fast-forwards an existing clean checkout
     of the selected branch (default `main`; -Branch <name>) (fetch +
     pull --ff-only + submodule refresh), so re-running
     this command updates the installed checkout — and this installer —
     itself. A directory that cannot be updated safely is left untouched.
  3. Hands off to `bun <checkout>\scripts\install.mjs` from the updated
     checkout, which builds DASS through the pinned adapter and injects it
     into Discord Desktop. Pass --no-update (or -NoUpdate when running the
     file) to build the existing checkout as-is.

When this file is run from a local file (not piped through `iex`), the
update above may replace it mid-run, so it re-executes the updated copy
exactly once before handing off.

Argument note: `irm ... | iex` cannot take arguments. To pass options such
as -DryRun, -Dir, or -NoUpdate, download the script, inspect it, and run
the local file, or pass options when invoking it as a file.
Linux users: use scripts/install.sh instead.
#>
[CmdletBinding()]
param(
    [string]$Dir,
    [string]$Target,
    [string]$Branch,
    [switch]$Update,
    [switch]$NoUpdate,
    [switch]$DryRun,
    [switch]$Help,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$RemainingArgs
)

$script:RepositoryUrl = 'https://github.com/alkalines/DASS.git'
$script:MinimumBunVersion = '1.3.0'
$script:TestedBunVersion = '1.4.5'
$script:MinimumNodeMajor = 22

$script:UsageText = @'
Usage: install.ps1 [-Dir <path>] [-Target <value>] [-NoUpdate] [-DryRun] [-Help]

Standalone bootstrap for the DASS one-command installer (Windows). It checks
prerequisites, clones or updates the repository, then runs the installer
from that checkout. It never installs Bun, Git, or Node for you.

Options:
  -Dir <path>        Checkout directory (default:
                     %USERPROFILE%\Documents\alkalines-DASS; env
                     DASS_INSTALL_DIR overrides the default). The installer
                     style `--dir <path>` is also accepted when running the
                     local file.
  -Target <value>    auto | equibop | discord-desktop (default:
                     discord-desktop on Windows; env DASS_INSTALL_TARGET).
                     Forwarded to install.mjs.
  -Branch <name>     Branch to clone/update (default: main; env
                     DASS_INSTALL_BRANCH).
  -NoUpdate          Do not fetch/pull; build the existing checkout as-is.
                     Requires an existing checkout.
  -DryRun            Print the resolved plan and change nothing on disk.
  -Help              Show this text.

Cautious alternative: download and inspect this script before running it.
Note: the `irm ... | iex` form cannot pass arguments; download the script
to use -Dir, -Target, -NoUpdate, or -DryRun. Re-running the one-command
form updates the installed checkout itself (unless -NoUpdate is passed).
'@

function Show-PrerequisiteWarning {
    param([string]$Message, [string]$Instructions)
    Write-Host "Warning: $Message"
    Write-Host $Instructions
}

function Get-VersionParts {
    param([string]$VersionText)
    $parts = ($VersionText.Trim() -split '\.')
    $numbers = @()
    foreach ($part in $parts) {
        try { $numbers += [int]$part } catch { $numbers += 0 }
    }
    while ($numbers.Count -lt 3) { $numbers += 0 }
    return $numbers
}

function Invoke-GitCapture {
    param([string]$Directory, [string[]]$GitArgs)
    $output = & git -C $Directory @GitArgs 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    return (($output -join "`n").Trim())
}

function Test-DassRemote {
    param([string]$RemoteUrl)
    return ($RemoteUrl -match '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)alkalines/DASS(\.git)?$')
}

function Get-CheckoutClassification {
    param([string]$Directory, [bool]$SkipUpdate, [string]$BranchName)
    $result = @{ Action = ''; Reason = ''; Revision = '' }
    if (-not (Test-Path $Directory)) {
        if ($SkipUpdate) {
            $result.Action = 'refuse'
            $result.Reason = 'the install directory does not exist and --no-update requires an existing checkout'
        } else {
            $result.Action = 'clone'
            $result.Reason = 'install directory does not exist yet'
        }
        return $result
    }
    $topLevel = Invoke-GitCapture $Directory @('rev-parse', '--show-toplevel')
    if ($null -eq $topLevel) {
        $result.Action = 'refuse'
        $result.Reason = 'the install directory is not the root of a git checkout'
        return $result
    }
    $directoryFull = [System.IO.Path]::GetFullPath($Directory)
    $topLevelFull = [System.IO.Path]::GetFullPath($topLevel)
    if ($directoryFull -ne $topLevelFull) {
        $result.Action = 'refuse'
        $result.Reason = 'the install directory is not the root of a git checkout'
        return $result
    }
    $remoteUrl = Invoke-GitCapture $Directory @('config', '--get', 'remote.origin.url')
    if ($null -eq $remoteUrl) { $remoteUrl = '' }
    if (-not (Test-DassRemote $remoteUrl)) {
        $result.Action = 'refuse'
        $result.Reason = "the origin remote is `"$remoteUrl`" instead of alkalines/DASS"
        return $result
    }
    $result.Revision = Invoke-GitCapture $Directory @('rev-parse', 'HEAD')
    if ($null -eq $result.Revision) { $result.Revision = '' }
    if ($SkipUpdate) {
        $result.Action = 'use-as-is'
        $result.Reason = 'using the existing checkout as-is (--no-update)'
        return $result
    }
    $branch = Invoke-GitCapture $Directory @('branch', '--show-current')
    if ($branch -ne $BranchName) {
        $result.Action = 'refuse'
        if ($branch) {
            $result.Reason = "the checkout is on branch `"$branch`" instead of $BranchName"
        } else {
            $result.Reason = "the checkout is in detached HEAD state instead of $BranchName"
        }
        return $result
    }
    $status = Invoke-GitCapture $Directory @('status', '--porcelain')
    if ($null -eq $status) { $status = '' }
    if ($status.Length -gt 0) {
        $result.Action = 'refuse'
        $result.Reason = 'the checkout has uncommitted changes'
        return $result
    }
    $originBranch = Invoke-GitCapture $Directory @('rev-parse', '--verify', '--quiet', "refs/remotes/origin/$BranchName")
    if ($null -ne $originBranch) {
        if ($result.Revision -eq $originBranch) {
            $result.Action = 'current'
            $result.Reason = "checkout is already at the latest known origin/$BranchName"
        } else {
            & git -C $Directory merge-base --is-ancestor $result.Revision $originBranch 2>$null
            if ($LASTEXITCODE -eq 0) {
                $result.Action = 'fast-forward'
                $result.Reason = "clean DASS checkout on $BranchName is behind origin/$BranchName"
            } else {
                & git -C $Directory merge-base --is-ancestor $originBranch $result.Revision 2>$null
                if ($LASTEXITCODE -eq 0) {
                    $result.Action = 'current'
                    $result.Reason = "local $BranchName is ahead of origin/$BranchName; there is nothing to fast-forward"
                } else {
                    $result.Action = 'refuse'
                    $result.Reason = "local $BranchName and origin/$BranchName have diverged"
                }
            }
        }
    } else {
        $result.Action = 'update'
        $result.Reason = "relation to origin/$BranchName is not known without fetching"
    }
    return $result
}

function Refresh-Submodules {
    param([string]$Directory)
    & git -C $Directory submodule update --init --recursive
    if ($LASTEXITCODE -ne 0) { throw 'Refreshing the pinned submodules failed.' }
}

# Accept installer-style tokens (--dry-run, --dir <path>, ...) when this file
# is invoked directly, in addition to the PowerShell parameters above.
for ($index = 0; $index -lt $RemainingArgs.Count; $index++) {
    $token = $RemainingArgs[$index]
    if ($token -eq '--dir') {
        $index++
        if ($index -ge $RemainingArgs.Count) { throw '--dir requires a path value.' }
        if (-not $Dir) { $Dir = $RemainingArgs[$index] }
    } elseif ($token.StartsWith('--dir=')) {
        if (-not $Dir) { $Dir = $token.Substring(6) }
    } elseif ($token -eq '--target') {
        $index++
        if ($index -ge $RemainingArgs.Count) { throw '--target requires a value.' }
        if (-not $Target) { $Target = $RemainingArgs[$index] }
    } elseif ($token.StartsWith('--target=')) {
        if (-not $Target) { $Target = $token.Substring(9) }
    } elseif ($token -eq '--branch') {
        $index++
        if ($index -ge $RemainingArgs.Count) { throw '--branch requires a branch name.' }
        if (-not $Branch) { $Branch = $RemainingArgs[$index] }
    } elseif ($token.StartsWith('--branch=')) {
        if (-not $Branch) { $Branch = $token.Substring(9) }
    } elseif ($token -eq '--update') {
        $Update = $true
    } elseif ($token -eq '--no-update') {
        $NoUpdate = $true
    } elseif ($token -eq '--dry-run') {
        $DryRun = $true
    } elseif ($token -eq '--help' -or $token -eq '-h') {
        $Help = $true
    } else {
        throw "Unknown argument: $token (see -Help)."
    }
}
if ($Update -and $NoUpdate) { throw '-Update and -NoUpdate cannot be used together.' }
if ($Help) {
    Write-Host $script:UsageText
    return
}

# Windows PowerShell 5.1 only runs on Windows; PowerShell 7+ exposes $IsWindows.
$isWindowsHost = $true
if ($PSVersionTable.PSVersion.Major -ge 6) { $isWindowsHost = [bool]$IsWindows }
if (-not $isWindowsHost) {
    throw 'The DASS one-command installer for Windows must run in PowerShell on Windows. On Linux, use scripts/install.sh in a terminal instead.'
}

# --- Prerequisites (before any clone, update, or build) --------------------

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) {
    Show-PrerequisiteWarning 'Bun was not found on PATH.' "DASS requires Bun >= $($script:MinimumBunVersion) (tested with $($script:TestedBunVersion)). This installer will not install Bun automatically. Install Bun in PowerShell with: powershell -c `"irm bun.sh/install.ps1 | iex`" (requires Windows 10 1809 or newer; https://bun.sh/docs/installation)"
    throw 'Bun prerequisite missing (see warning above).'
}
$bunVersion = ((& bun --version | Select-Object -First 1) -join '').Trim()
$bunParts = Get-VersionParts $bunVersion
if ($bunParts[0] -lt 1 -or ($bunParts[0] -eq 1 -and $bunParts[1] -lt 3)) {
    Show-PrerequisiteWarning "Bun $bunVersion is too old; DASS requires Bun >= $($script:MinimumBunVersion) (tested with $($script:TestedBunVersion))." 'Install Bun in PowerShell with: powershell -c "irm bun.sh/install.ps1 | iex" (requires Windows 10 1809 or newer; https://bun.sh/docs/installation)'
    throw 'Bun version prerequisite not met (see warning above).'
}
Write-Host "Bun $bunVersion found (>= $($script:MinimumBunVersion))."

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Show-PrerequisiteWarning 'Git was not found on PATH.' 'DASS requires Git to clone or update the repository and its pinned submodules. This installer will not install Git automatically. Install Git for Windows from https://git-scm.com/download/win'
    throw 'Git prerequisite missing (see warning above).'
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Show-PrerequisiteWarning 'Node.js was not found on PATH.' "The DASS build adapter requires Node >= $($script:MinimumNodeMajor). This installer will not install Node automatically. Install Node.js $($script:MinimumNodeMajor) or newer from https://nodejs.org/en/download (or winget install OpenJS.NodeJS.LTS)."
    throw 'Node prerequisite missing (see warning above).'
}
$nodeVersion = ((& node --version | Select-Object -First 1) -join '').Trim()
$nodeParts = Get-VersionParts ($nodeVersion.TrimStart('v'))
if ($nodeParts[0] -lt $script:MinimumNodeMajor) {
    Show-PrerequisiteWarning "Node $nodeVersion is too old; the DASS build adapter requires Node >= $($script:MinimumNodeMajor)." "Install Node.js $($script:MinimumNodeMajor) or newer from https://nodejs.org/en/download (or winget install OpenJS.NodeJS.LTS)."
    throw 'Node version prerequisite not met (see warning above).'
}
Write-Host "Node $nodeVersion and Git found."

# --- Install directory ------------------------------------------------------

$installDir = $Dir
if (-not $installDir) { $installDir = $env:DASS_INSTALL_DIR }
if (-not $installDir) {
    if (-not $env:USERPROFILE) { throw 'USERPROFILE is not set; pass -Dir <path> explicitly.' }
    $installDir = Join-Path $env:USERPROFILE 'Documents\alkalines-DASS'
}
if ($installDir -eq '~') {
    $installDir = $env:USERPROFILE
} elseif ($installDir.StartsWith('~\') -or $installDir.StartsWith('~/')) {
    $installDir = Join-Path $env:USERPROFILE $installDir.Substring(2)
}
if (-not [System.IO.Path]::IsPathRooted($installDir)) {
    $installDir = Join-Path (Get-Location).Path $installDir
}
$installDir = [System.IO.Path]::GetFullPath($installDir)
Write-Host "Install directory: $installDir"

$branchName = $Branch
if (-not $branchName) { $branchName = $env:DASS_INSTALL_BRANCH }
if (-not $branchName) { $branchName = 'main' }
if ($branchName -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]*$' -or $branchName.Contains('..') -or $branchName.EndsWith('/') -or $branchName.EndsWith('.')) {
    throw "Invalid branch name: $branchName (expected a plain name such as main or dev)."
}
Write-Host "Branch: $branchName"

$skipUpdate = [bool]$NoUpdate
$classification = Get-CheckoutClassification $installDir $skipUpdate $branchName

# --- Dry run: print the plan, change nothing --------------------------------

if ($DryRun) {
    Write-Host "`nDry run - resolved plan (nothing on disk will be changed):"
    Write-Host "  Prerequisites: Bun $bunVersion, Git present, Node $nodeVersion."
    switch ($classification.Action) {
        'clone' {
            Write-Host "  Checkout: clone $($script:RepositoryUrl) ($branchName) into $installDir, refresh submodules, then hand off to scripts\install.mjs from that checkout."
        }
        'fast-forward' {
            Write-Host "  Checkout: fetch origin/main and fast-forward the clean checkout in $installDir ($($classification.Reason)), refresh submodules, then hand off to scripts\install.mjs."
        }
        'current' {
            Write-Host "  Checkout: report $installDir current ($($classification.Reason) at $($classification.Revision)), refresh submodules, then hand off to scripts\install.mjs."
        }
        'update' {
            Write-Host "  Checkout: fetch origin/main and fast-forward $installDir if behind (or report it current), refresh submodules, then hand off to scripts\install.mjs."
        }
        'use-as-is' {
            Write-Host "  Checkout: skip fetch/pull and build the existing checkout as-is (--no-update, revision $($classification.Revision))."
        }
        'refuse' {
            Write-Host "  Checkout: refuse (nothing would be changed): $($classification.Reason)."
            Write-Host 'Dry run finished; no clone, fetch, pull, build, write, or inject was performed.'
            throw "Dry-run plan refuses the checkout in $installDir (see above)."
        }
        default {
            throw "Internal error: unhandled checkout state `"$($classification.Action)`"."
        }
    }
    Write-Host 'Dry run finished; no clone, fetch, pull, build, write, or inject was performed.'
    return
}

# --- Clone or self-update ----------------------------------------------------

switch ($classification.Action) {
    'clone' {
        & git clone --branch $branchName $script:RepositoryUrl $installDir
        if ($LASTEXITCODE -ne 0) { throw "Cloning $($script:RepositoryUrl) ($branchName) into $installDir failed." }
        Refresh-Submodules $installDir
        $clonedRevision = Invoke-GitCapture $installDir @('rev-parse', 'HEAD')
        Write-Host "Cloned DASS into $installDir at revision $clonedRevision."
    }
    'use-as-is' {
        Write-Host "Using the existing checkout as-is (--no-update) at revision $($classification.Revision)."
    }
    'current' {
        Refresh-Submodules $installDir
        Write-Host "Checkout in $installDir is already up to date at revision $($classification.Revision)."
    }
    'fast-forward' { }
    'update' { }
    'refuse' {
        throw "Refusing to touch ${installDir}: $($classification.Reason). Resolve this, or re-run with -NoUpdate to build the existing checkout as-is. Nothing was changed."
    }
    default {
        if ($classification.Action -ne 'update') {
            throw "Internal error: unhandled checkout state `"$($classification.Action)`"."
        }
    }
}

if ($classification.Action -eq 'fast-forward' -or $classification.Action -eq 'update') {
    $previousRevision = $classification.Revision
    & git -C $installDir fetch origin $branchName
    if ($LASTEXITCODE -ne 0) {
        throw 'Self-update failed: fetching the latest main did not succeed (for example, there is no network connection). Nothing was built. Re-run with -NoUpdate to proceed with the existing checkout as-is.'
    }
    $classification = Get-CheckoutClassification $installDir $skipUpdate $branchName
    if ($classification.Action -eq 'current') {
        Refresh-Submodules $installDir
        $currentRevision = Invoke-GitCapture $installDir @('rev-parse', 'HEAD')
        Write-Host "Checkout in $installDir is already up to date at revision $currentRevision."
    } elseif ($classification.Action -eq 'fast-forward') {
        & git -C $installDir pull --ff-only origin $branchName
        if ($LASTEXITCODE -ne 0) {
            throw "Fast-forwarding $installDir failed; local $branchName and origin/$branchName may have diverged. Nothing was merged. Resolve this, or re-run with -NoUpdate to build the existing checkout as-is."
        }
        Refresh-Submodules $installDir
        $newRevision = Invoke-GitCapture $installDir @('rev-parse', 'HEAD')
        Write-Host "Updated ${installDir}: $previousRevision -> $newRevision."
    } elseif ($classification.Action -eq 'refuse') {
        throw "Refusing to touch ${installDir}: $($classification.Reason). Resolve this, or re-run with -NoUpdate to build the existing checkout as-is. Nothing was changed."
    } else {
        throw "Refusing to touch ${installDir}: $($classification.Reason). Nothing was changed."
    }
}

# Arguments for the shared installer (installer-style tokens).
$forwardArgs = @("--dir=$installDir")
if ($Target) { $forwardArgs += "--target=$Target" }
$forwardArgs += "--branch=$branchName"
if ($NoUpdate) { $forwardArgs += '--no-update' }
if ($DryRun) { $forwardArgs += '--dry-run' }
if ($Update) { $forwardArgs += '--update' }

# --- Re-exec the updated entrypoint once (local-file form only) -------------

$scriptPath = $MyInvocation.MyCommand.Path
if (-not $env:DASS_INSTALL_REEXECUTED -and $scriptPath -and (Test-Path $scriptPath)) {
    $updatedScript = Join-Path $installDir 'scripts\install.ps1'
    if (Test-Path $updatedScript) {
        $psForwardArgs = @('-Dir', $installDir)
        $psForwardArgs += @('-Branch', $branchName)
        if ($Target) { $psForwardArgs += @('-Target', $Target) }
        if ($NoUpdate) { $psForwardArgs += '-NoUpdate' }
        if ($DryRun) { $psForwardArgs += '-DryRun' }
        if ($Update) { $psForwardArgs += '-Update' }
        $shellCommand = if (Get-Command pwsh -ErrorAction SilentlyContinue) { 'pwsh' } else { 'powershell' }
        $env:DASS_INSTALL_REEXECUTED = '1'
        & $shellCommand -NoProfile -File $updatedScript @psForwardArgs
        if ($LASTEXITCODE -ne 0) { throw "The updated entrypoint exited with code $LASTEXITCODE." }
        return
    }
}

# --- Hand off to the shared installer in the updated checkout ---------------

$env:DASS_INSTALL_BOOTSTRAPPED = '1'
& bun (Join-Path $installDir 'scripts\install.mjs') @forwardArgs
if ($LASTEXITCODE -ne 0) { throw "The DASS installer exited with code $LASTEXITCODE." }
