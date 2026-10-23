<#
.SYNOPSIS
  Creator Recommend WinOS: idempotent OpenSSH hardening of the Windows Server host (Tencent Cloud Lighthouse HK;
  also works on Alibaba Cloud). Key-only SSH, TCP 22 only from the control plane, loopback-only local forwarding
  (BitBrowser API 127.0.0.1:54345 + CDP ports).

.DESCRIPTION
  Safe to run repeatedly. Every change is validated before it goes live and rolled back if sshd does not come back:
    1. Elevation / input checks (IPv4/CIDR, OpenSSH public key line).
    2. Firewall first: the default allow-any rule (OpenSSH-Server-In-TCP) is disabled and a rule allowing TCP 22 only
       from -ControlPlaneIp is created/updated.
    3. First-start path (sshd never started, no sshd_config): host keys are generated with `ssh-keygen -A`
       WITHOUT starting sshd, so sshd never runs with the default password configuration.
    4. Public key APPENDED (never overwritten) to administrators_authorized_keys and, as a fallback for localized
       group names, to the user's own ~/.ssh/authorized_keys. ACLs set by SID (works on zh-CN Windows).
    5. Final sshd_config = managed block (# BEGIN/END winos-managed) at the TOP, above every Match block, followed
       by the existing sshd_config or, if none exists yet, sshd_config_default. Validated with `sshd -t` and
       `sshd -T` (effective values for the SSH user from the control-plane address) before it is installed, and
       again after installation.
    6. Only then is sshd set to Automatic and started (or restarted); port 22 and effective values are asserted.
    7. On failure: sshd stopped, previous sshd_config restored (or removed if there was none), generated host keys
       and appended key files reverted, firewall rules and the original StartupType restored.
  Options listed by Microsoft as unsupported in Windows OpenSSH (AllowStreamLocalForwarding, X11Forwarding,
  PermitTunnel, KbdInteractive/ChallengeResponseAuthentication, ...) are deliberately not written.
  Not touched: RDP (unless -RestrictRdpTo is given), TAT agent, cloud console VNC/OrcaTerm, local accounts, passwords.

.PARAMETER ControlPlaneIp   One or more IPv4 addresses/CIDRs allowed to reach TCP 22.
.PARAMETER PublicKey        Control-plane public key line, e.g. "ssh-ed25519 AAAA... igcloud".
.PARAMETER SshUser          Windows account used for SSH (default Administrator).
.PARAMETER RestrictRdpTo    Optional: scope the built-in Remote Desktop firewall rules to these addresses.
.PARAMETER DryRun           Validate and print the plan (including sshd -t on the candidate config); change nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File setup-host.ps1 -ControlPlaneIp 203.0.113.7 -PublicKey "ssh-ed25519 AAAA... igcloud" -DryRun
  powershell -ExecutionPolicy Bypass -File setup-host.ps1 -ControlPlaneIp 203.0.113.7 -PublicKey "ssh-ed25519 AAAA... igcloud"
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string[]]$ControlPlaneIp,
  [Parameter(Mandatory = $true)][string]$PublicKey,
  [string]$SshUser = 'Administrator',
  [string[]]$RestrictRdpTo = @(),
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

$BeginMarker = '# BEGIN winos-managed'
$EndMarker = '# END winos-managed'
$FirewallRuleName = 'winos-ssh-control-plane'
$DefaultSshRuleName = 'OpenSSH-Server-In-TCP'
$AdminsSid = 'S-1-5-32-544'
$SystemSid = 'S-1-5-18'
$SshDir = Join-Path $env:ProgramData 'ssh'
$ConfigPath = Join-Path $SshDir 'sshd_config'
$AdminKeysPath = Join-Path $SshDir 'administrators_authorized_keys'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function Write-Step([string]$Text) { Write-Host "==> $Text" }
$Utf8NoBom = New-Object Text.UTF8Encoding($false)
# `powershell -File` passes "a,b" as one string: accept comma-separated lists as well as real arrays.
$ControlPlaneIp = @($ControlPlaneIp | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$RestrictRdpTo = @($RestrictRdpTo | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($ControlPlaneIp.Count -eq 0) { throw 'setup-host: ControlPlaneIp is empty' }
function Fail([string]$Text) { throw "setup-host: $Text" }

# ---------- 1. Preconditions ----------
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail 'run this script in an elevated (Administrator) PowerShell' }

$ipPattern = '^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(/(3[0-2]|[12]?\d))?$'
foreach ($ip in @($ControlPlaneIp + $RestrictRdpTo)) {
  if ($ip -notmatch $ipPattern) { Fail "invalid IPv4/CIDR: $ip" }
  if ($ip -match '^0\.0\.0\.0(/0)?$') { Fail 'refusing 0.0.0.0/0: SSH must be limited to the control plane' }
}
$PublicKey = $PublicKey.Trim()
if ($PublicKey -notmatch '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/=]{40,}( [^\r\n]{0,200})?$') { Fail 'PublicKey must be a single OpenSSH public key line (ssh-ed25519 AAAA... comment)' }
$keyBody = ($PublicKey -split ' ')[0..1] -join ' '
if ($SshUser -notmatch '^[A-Za-z0-9._-]{1,64}$') { Fail "invalid SshUser: $SshUser" }

$adminsName = (New-Object Security.Principal.SecurityIdentifier($AdminsSid)).Translate([Security.Principal.NTAccount]).Value
Write-Step "Built-in administrators group resolves to '$adminsName' (SID $AdminsSid)"
$userIsAdmin = $false
try {
  $member = Get-LocalGroupMember -SID $AdminsSid -ErrorAction Stop | Where-Object { $_.Name -match ('\\' + [regex]::Escape($SshUser) + '$') }
  $userIsAdmin = [bool]$member
} catch { Write-Warning 'Could not enumerate local administrators; assuming the SSH user is an administrator.'; $userIsAdmin = $true }
$userProfile = $null
try { $userProfile = (Get-CimInstance Win32_UserProfile | Where-Object { $_.LocalPath -match ('\\' + [regex]::Escape($SshUser) + '$') } | Select-Object -First 1).LocalPath } catch { }
if (-not $userProfile) { $candidate = Join-Path $env:SystemDrive ('Users\' + $SshUser); if (Test-Path $candidate) { $userProfile = $candidate } }

# ---------- 2. OpenSSH Server present ----------
$capability = Get-WindowsCapability -Online | Where-Object Name -like 'OpenSSH.Server*' | Select-Object -First 1
if (-not $capability) { Fail 'OpenSSH.Server capability not found on this image' }
if ($capability.State -ne 'Installed') {
  if ($DryRun) { Write-Step "[dry-run] would install $($capability.Name)" }
  else { Write-Step "Installing $($capability.Name)"; Add-WindowsCapability -Online -Name $capability.Name | Out-Null }
}
$sshdExe = Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe'
if (-not (Test-Path $sshdExe)) { $cmd = Get-Command sshd.exe -ErrorAction SilentlyContinue; if ($cmd) { $sshdExe = $cmd.Source } }
if (-not (Test-Path $sshdExe) -and -not $DryRun) { Fail 'sshd.exe not found after installation' }

# ---------- state captured for rollback ----------
$state = @{
  ConfigBackup = $null
  KeyFiles = @{}                         # path -> backup path or '' when the file did not exist
  DefaultRuleEnabled = $null; OwnRuleExisted = $false; OwnRuleAddress = $null
  RdpRules = @{}                         # rule name -> previous RemoteAddress list
  ServiceWasRunning = $false; StartupType = $null
  ConfigCreated = $false                 # sshd_config did not exist before this run
  SshDirCreated = $false; CreatedHostKeys = @()
}

function Backup-File([string]$Path) {
  if ($state.KeyFiles.ContainsKey($Path)) { return }
  if (Test-Path $Path) { $bak = "$Path.winos-bak-$Stamp"; Copy-Item $Path $bak -Force; $state.KeyFiles[$Path] = $bak }
  else { $state.KeyFiles[$Path] = '' }
}

function Set-KeyAcl([string]$Path, [string]$OwnerAccount) {
  # By SID, so localized group names (e.g. zh-CN) do not matter. Only owner/Administrators/SYSTEM may read.
  $grants = @('/grant', "*${AdminsSid}:F", '/grant', "*${SystemSid}:F")
  if ($OwnerAccount) { $grants += @('/grant', "${OwnerAccount}:F") }
  & icacls.exe $Path /inheritance:r @grants | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "icacls failed for $Path" }
}

function Add-AuthorizedKey([string]$Path, [string]$OwnerAccount) {
  $dir = Split-Path $Path -Parent
  $lines = @()
  if (Test-Path $Path) { $lines = @([IO.File]::ReadAllLines($Path) | Where-Object { $_.Trim() -ne '' }) }
  $present = @($lines | Where-Object { (($_.Trim() -split ' ')[0..1] -join ' ') -eq $keyBody }).Count -gt 0
  if ($present) { Write-Step "Key already present in $Path (kept, not duplicated)"; if (-not $DryRun) { Set-KeyAcl $Path $OwnerAccount }; return }
  if ($DryRun) { Write-Step "[dry-run] would append the key to $Path (existing $($lines.Count) key(s) kept)"; return }
  Backup-File $Path
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $out = @($lines + $PublicKey)
  [IO.File]::WriteAllText($Path, (($out -join "`n") + "`n"), $Utf8NoBom)
  Set-KeyAcl $Path $OwnerAccount
  Write-Step "Appended key to $Path (now $($out.Count) key(s))"
}

function New-ManagedConfig([string]$Current) {
  $block = @(
    "$BeginMarker (setup-host.ps1 $Stamp) - global settings; must stay above every Match block",
    'PubkeyAuthentication yes',
    'PasswordAuthentication no',
    'PermitEmptyPasswords no',
    'AllowTcpForwarding local',
    'PermitOpen 127.0.0.1:*',
    'GatewayPorts no',
    'AllowAgentForwarding no',
    # Not written on purpose: AllowStreamLocalForwarding, X11Forwarding, PermitTunnel, KbdInteractive/
    # ChallengeResponseAuthentication are on Microsoft's "not supported in Windows OpenSSH" list
    # (those features do not exist there; password logins are closed by PasswordAuthentication no).
    $EndMarker
  )
  # Drop a previous managed block (idempotency), keep every other line untouched, prepend the new block.
  $kept = New-Object System.Collections.Generic.List[string]
  $inside = $false
  foreach ($line in ($Current -split "`r?`n")) {
    if ($line.StartsWith($BeginMarker)) { $inside = $true; continue }
    if ($inside) { if ($line.StartsWith($EndMarker)) { $inside = $false }; continue }
    $kept.Add($line)
  }
  if ($inside) { Fail 'unterminated winos-managed block in sshd_config; fix it manually (backup is untouched)' }
  return ((@($block) + @('') + $kept.ToArray()) -join "`r`n").TrimEnd() + "`r`n"
}

function Test-SshdConfig([string]$Path, [string]$HostKey) {
  $hk = @(); if ($HostKey) { $hk = @('-h', $HostKey) }
  $output = & $sshdExe -t -f $Path @hk 2>&1
  if ($LASTEXITCODE -ne 0) { Fail ("sshd -t rejected the candidate config: " + (($output | Out-String).Trim())) }
}

function Assert-Effective([string]$Path, [string]$HostKey) {
  # Evaluated for the SSH user connecting from the control plane, so Match blocks are taken into account.
  $addr = (@($ControlPlaneIp)[0] -split '/')[0]
  $hk = @(); if ($HostKey) { $hk = @('-h', $HostKey) }
  $effective = & $sshdExe -T -f $Path @hk -C "user=$SshUser,host=control-plane,addr=$addr" 2>&1
  if ($LASTEXITCODE -ne 0) { Fail ("sshd -T failed: " + (($effective | Out-String).Trim())) }
  $text = ($effective | Out-String).ToLowerInvariant()
  foreach ($want in @('passwordauthentication no', 'pubkeyauthentication yes', 'allowtcpforwarding local', 'gatewayports no', 'permitopen 127.0.0.1:*')) {
    if ($text -notmatch ('(?m)^' + [regex]::Escape($want) + '\s*$')) { Fail "effective sshd setting missing: '$want'" }
  }
  Write-Step "Effective sshd settings verified (sshd -T -f $Path)"
}

function Set-PrivateAcl([string]$Path) {
  & icacls.exe $Path /inheritance:r /grant "*${SystemSid}:F" /grant "*${AdminsSid}:F" | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "icacls failed for $Path" }
}

function Initialize-HostKeys {
  # First-start path: generate host keys WITHOUT starting sshd (no window with the default password config).
  if (-not (Test-Path $SshDir)) { New-Item -ItemType Directory -Path $SshDir -Force | Out-Null; $state.SshDirCreated = $true; Set-PrivateAcl $SshDir }
  $before = @(Get-ChildItem $SshDir -Filter 'ssh_host_*' -ErrorAction SilentlyContinue | ForEach-Object FullName)
  $keygen = Join-Path (Split-Path $sshdExe -Parent) 'ssh-keygen.exe'
  if (-not (Test-Path $keygen)) { Fail 'ssh-keygen.exe not found next to sshd.exe' }
  Push-Location $SshDir
  try { $out = & $keygen -A 2>&1; if ($LASTEXITCODE -ne 0) { Write-Warning ("ssh-keygen -A: " + (($out | Out-String).Trim())) } } finally { Pop-Location }
  $ed = Join-Path $SshDir 'ssh_host_ed25519_key'
  if (-not (Test-Path $ed)) {
    # Fallback when -A writes elsewhere on this build: create the ed25519 key explicitly ('""' = empty passphrase in PS 5.1).
    $out = & $keygen -q -t ed25519 -N '""' -f $ed 2>&1
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $ed)) { Fail ("could not generate host key: " + (($out | Out-String).Trim())) }
  }
  $after = @(Get-ChildItem $SshDir -Filter 'ssh_host_*' | ForEach-Object FullName)
  $state.CreatedHostKeys = @($after | Where-Object { $before -notcontains $_ })
  foreach ($key in @(Get-ChildItem $SshDir -Filter 'ssh_host_*_key')) { Set-PrivateAcl $key.FullName }
  Write-Step ("Host keys ready (" + $state.CreatedHostKeys.Count + " generated, sshd not started)")
}

function New-TempHostKey {
  # Dry-run on a never-started host: validate with a throwaway key in %TEMP%; ProgramData is not touched.
  $keygen = Join-Path (Split-Path $sshdExe -Parent) 'ssh-keygen.exe'
  $tmp = Join-Path $env:TEMP "winos-dryrun-hostkey-$Stamp"
  $out = & $keygen -q -t ed25519 -N '""' -f $tmp 2>&1
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $tmp)) { Fail ("could not create a temporary host key: " + (($out | Out-String).Trim())) }
  return $tmp
}

function Wait-Port22 {
  for ($i = 0; $i -lt 20; $i++) {
    if (Get-NetTCPConnection -State Listen -LocalPort 22 -ErrorAction SilentlyContinue) { return }
    Start-Sleep -Milliseconds 500
  }
  Fail 'sshd is not listening on port 22 after restart'
}

function Invoke-Rollback {
  Write-Warning 'Rolling back to the previous state...'
  try {
    Stop-Service sshd -ErrorAction SilentlyContinue
    if ($state.ConfigBackup) { Copy-Item $state.ConfigBackup $ConfigPath -Force; Write-Warning "restored $ConfigPath" }
    elseif ($state.ConfigCreated -and (Test-Path $ConfigPath)) { Remove-Item $ConfigPath -Force; Write-Warning "removed $ConfigPath (it did not exist before)" }
    foreach ($key in @($state.CreatedHostKeys)) { Remove-Item $key -Force -ErrorAction SilentlyContinue }
    if ($state.CreatedHostKeys.Count) { Write-Warning ("removed " + $state.CreatedHostKeys.Count + " host key file(s) generated by this run") }
    foreach ($path in @($state.KeyFiles.Keys)) {
      $bak = $state.KeyFiles[$path]
      if ($bak) { Copy-Item $bak $path -Force } elseif (Test-Path $path) { Remove-Item $path -Force }
      Write-Warning "restored $path"
    }
    if (-not $state.OwnRuleExisted) { Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule }
    elseif ($state.OwnRuleAddress) { Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue | Set-NetFirewallRule -RemoteAddress $state.OwnRuleAddress }
    if ($null -ne $state.DefaultRuleEnabled) { Set-NetFirewallRule -Name $DefaultSshRuleName -Enabled $state.DefaultRuleEnabled -ErrorAction SilentlyContinue }
    foreach ($name in @($state.RdpRules.Keys)) { Set-NetFirewallRule -Name $name -RemoteAddress $state.RdpRules[$name] -ErrorAction SilentlyContinue }
    if ($state.StartupType) { Set-Service -Name sshd -StartupType $state.StartupType -ErrorAction SilentlyContinue; Write-Warning "sshd startup type restored to $($state.StartupType)" }
    if ($state.SshDirCreated -and (Test-Path $SshDir) -and -not (Get-ChildItem $SshDir -Force)) { Remove-Item $SshDir -Force }
    if ($state.ServiceWasRunning) { Start-Service sshd -ErrorAction SilentlyContinue }
  } catch { Write-Warning ("rollback incomplete: " + $_.Exception.Message + ' - use the cloud console (VNC/OrcaTerm) or TAT to inspect') }
}

function Write-FirewallProfileReport {
  # Read-only: report Windows Firewall profile state. This script never enables profiles or changes defaults;
  # enabling them needs an explicit operator decision (RDP/TAT recovery paths must be confirmed first).
  $profiles = @(Get-NetFirewallProfile -ErrorAction SilentlyContinue)
  if (-not $profiles.Count) { Write-Warning 'Could not read Windows Firewall profiles (Get-NetFirewallProfile).'; return }
  foreach ($p in $profiles) { Write-Step ("Windows Firewall profile {0}: Enabled={1}, DefaultInboundAction={2}" -f $p.Name, $p.Enabled, $p.DefaultInboundAction) }
  $off = @($profiles | Where-Object { [string]$_.Enabled -ne 'True' })   # GpoBoolean: True / False / NotConfigured
  if ($off.Count) {
    Write-Warning ("Windows Firewall is DISABLED for: " + (($off | ForEach-Object Name) -join ', ') + ". Rules created here (SSH allow-list, any 54345 block) have NO effect until those profiles are enabled; only the cloud firewall protects the host. This script does not enable them.")
  }
}

# ---------- plan ----------
Write-Step "SSH user: $SshUser (administrator: $userIsAdmin; profile: $userProfile)"
Write-Step ("TCP 22 will be allowed only from: " + ($ControlPlaneIp -join ', '))
if ($RestrictRdpTo.Count) { Write-Step ("RDP rules will be scoped to: " + ($RestrictRdpTo -join ', ')) } else { Write-Step 'RDP firewall rules left unchanged (use the cloud firewall/security group for RDP)' }
Write-FirewallProfileReport

try {
  $svc = Get-Service sshd -ErrorAction SilentlyContinue
  $state.ServiceWasRunning = [bool]($svc -and $svc.Status -eq 'Running')
  if ($svc) { $state.StartupType = [string]$svc.StartType }

  # ---------- 3. Firewall first: no window where 22 is open to the world ----------
  $defaultRule = Get-NetFirewallRule -Name $DefaultSshRuleName -ErrorAction SilentlyContinue
  $ownRule = Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue
  if ($DryRun) {
    Write-Step ("[dry-run] would disable '$DefaultSshRuleName'" + $(if ($defaultRule) { " (currently enabled=$($defaultRule.Enabled))" } else { ' (not present)' }))
    Write-Step ("[dry-run] would " + $(if ($ownRule) { 'update' } else { 'create' }) + " firewall rule '$FirewallRuleName' for TCP 22")
  } else {
    if ($defaultRule) { $state.DefaultRuleEnabled = [string]$defaultRule.Enabled; Set-NetFirewallRule -Name $DefaultSshRuleName -Enabled False }
    if ($ownRule) {
      $state.OwnRuleExisted = $true
      $state.OwnRuleAddress = @(($ownRule | Get-NetFirewallAddressFilter).RemoteAddress)
      Set-NetFirewallRule -Name $FirewallRuleName -Enabled True -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $ControlPlaneIp -Profile Any
    } else {
      New-NetFirewallRule -Name $FirewallRuleName -DisplayName 'WinOS: SSH from control plane only' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $ControlPlaneIp -Profile Any | Out-Null
    }
    Write-Step "Firewall: TCP 22 only from $($ControlPlaneIp -join ', ')"
  }
  if ($RestrictRdpTo.Count) {
    # Built-in rule names are stable across languages; display groups ("Remote Desktop"/"远程桌面") are not.
    foreach ($rule in @(Get-NetFirewallRule -All | Where-Object { $_.Name -like 'RemoteDesktop-*' -and $_.Direction -eq 'Inbound' })) {
      if ($DryRun) { Write-Step "[dry-run] would scope $($rule.Name) to $($RestrictRdpTo -join ', ')"; continue }
      $state.RdpRules[$rule.Name] = @(($rule | Get-NetFirewallAddressFilter).RemoteAddress)
      Set-NetFirewallRule -Name $rule.Name -RemoteAddress $RestrictRdpTo
    }
  }

  # ---------- 4. Host keys: generated, never by starting sshd with the default (password) config ----------
  $hasHostKey = Test-Path (Join-Path $SshDir 'ssh_host_ed25519_key')
  $dryRunKey = $null
  if (-not $hasHostKey) {
    if ($DryRun) { Write-Step '[dry-run] would run ssh-keygen -A (sshd is not started)'; if (Test-Path $sshdExe) { $dryRunKey = New-TempHostKey } }
    else { Initialize-HostKeys }
  }

  # ---------- 5. Keys (append only) ----------
  if ($userIsAdmin) { Add-AuthorizedKey $AdminKeysPath $null }
  if ($userProfile) { Add-AuthorizedKey (Join-Path $userProfile '.ssh\authorized_keys') $SshUser }
  elseif (-not $userIsAdmin) { Fail "no profile directory for $SshUser; log in once with that account first" }

  # ---------- 6. Final sshd_config: built from the live file or sshd_config_default, validated, then installed ----------
  $current = ''
  if (Test-Path $ConfigPath) { $current = [IO.File]::ReadAllText($ConfigPath) }
  else {
    $default = Join-Path (Split-Path $sshdExe -Parent) 'sshd_config_default'
    if (-not (Test-Path $default)) { $default = Join-Path $env:WINDIR 'System32\OpenSSH\sshd_config_default' }
    if (Test-Path $default) { $current = [IO.File]::ReadAllText($default); Write-Step "No sshd_config yet: starting from $default" }
    elseif (-not $DryRun) { Fail 'neither sshd_config nor sshd_config_default exists' }
  }
  $candidateText = New-ManagedConfig $current
  $candidatePath = Join-Path $env:TEMP "winos-sshd_config-candidate-$Stamp"
  [IO.File]::WriteAllText($candidatePath, $candidateText, $Utf8NoBom)
  try {
    if (Test-Path $sshdExe) {
      Test-SshdConfig $candidatePath $dryRunKey; Write-Step 'Candidate sshd_config passed sshd -t'
      Assert-Effective $candidatePath $dryRunKey
    } elseif (-not $DryRun) { Fail 'sshd.exe missing; cannot validate' }
    else { Write-Step '[dry-run] OpenSSH not installed yet: candidate could not be validated' }
    if ($DryRun) { Write-Step '[dry-run] candidate config:'; Write-Host $candidateText; Write-Step '[dry-run] nothing was changed'; return }
    if (Test-Path $ConfigPath) { $state.ConfigBackup = "$ConfigPath.winos-bak-$Stamp"; Copy-Item $ConfigPath $state.ConfigBackup -Force }
    else { $state.ConfigCreated = $true }
    [IO.File]::WriteAllText($ConfigPath, $candidateText, $Utf8NoBom)
    # Same check on the installed file (default host key paths) before sshd ever runs it.
    Test-SshdConfig $ConfigPath $null
    Assert-Effective $ConfigPath $null
  } finally {
    Remove-Item $candidatePath -Force -ErrorAction SilentlyContinue
    if ($dryRunKey) { Remove-Item $dryRunKey, "$dryRunKey.pub" -Force -ErrorAction SilentlyContinue }
  }

  # ---------- 7. First start (or restart) only now, then verify ----------
  Set-Service -Name sshd -StartupType Automatic
  if ((Get-Service sshd).Status -eq 'Running') { Restart-Service sshd } else { Start-Service sshd }
  Wait-Port22
  Assert-Effective $ConfigPath $null
} catch {
  Write-Warning $_.Exception.Message
  if (-not $DryRun) { Invoke-Rollback }
  exit 1
}

# ---------- 8. Report (read-only) ----------
Write-FirewallProfileReport
$bit = Get-NetTCPConnection -State Listen -LocalPort 54345 -ErrorAction SilentlyContinue
if ($bit) {
  $exposed = @($bit | Where-Object { $_.LocalAddress -ne '127.0.0.1' })
  if ($exposed.Count) { Write-Warning ("BitBrowser API listens on " + (($exposed | ForEach-Object LocalAddress) -join ', ') + ': set it to 127.0.0.1 in BitBrowser settings') }
  else { Write-Step 'BitBrowser API listens on 127.0.0.1:54345 only (ok)' }
} else { Write-Warning 'BitBrowser API not listening yet: install BitBrowser, sign in, enable the Local API on 127.0.0.1:54345.' }

Write-Step 'Done. Host key fingerprint to pin in the control plane known_hosts:'
$hostKey = Join-Path $SshDir 'ssh_host_ed25519_key.pub'
$keygen = Join-Path (Split-Path $sshdExe -Parent) 'ssh-keygen.exe'
if ((Test-Path $hostKey) -and (Test-Path $keygen)) { & $keygen -lf $hostKey }
if (Test-Path $hostKey) { Get-Content $hostKey }
if ($state.ConfigBackup) { Write-Step "Previous sshd_config kept at $($state.ConfigBackup)" }
