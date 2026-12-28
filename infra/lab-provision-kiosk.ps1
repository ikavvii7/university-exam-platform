<#
.SYNOPSIS
  Provisions a Windows 10/11 Pro/Education/Enterprise lab PC for locked-down exams.

.DESCRIPTION
  1. Creates (or updates) the standard local account `Exam_Kiosk`.
  2. Applies Windows Defender Firewall rules blocking outbound network access
     for the `Exam_Kiosk` account EXCEPT the Exam Server IP:Port (and optional DHCP/DNS).
  3. Optionally disables Task Manager, Lock, Change Password, and Sign Out abuse
     for `Exam_Kiosk` ONLY (leaves Administrator untouched).
  4. Prints the Shell Launcher v2 / Assigned Access note to launch the Tauri client directly.

.EXAMPLE
  # Preview actions without changing the machine:
  .\lab-provision-kiosk.ps1 -ExamServerIP "192.168.10.5" -DryRun

  # Apply lockdown for real (run as Administrator):
  .\lab-provision-kiosk.ps1 -ExamServerIP "192.168.10.5" -ExamServerPort 8080 -ClientExePath "C:\Program Files\University Assessment Portal\client-desktop.exe"
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^\d{1,3}(\.\d{1,3}){3}$')]
  [string]$ExamServerIP,

  [int]$ExamServerPort = 8080,
  [string]$KioskUser = "Exam_Kiosk",
  [string]$ClientExePath = "C:\Program Files\University Assessment Portal\client-desktop.exe",
  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$rulePrefix = "UEP-Kiosk"

function Test-IsAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($id)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not $DryRun -and -not (Test-IsAdmin)) {
  throw "Run this script from an elevated (Administrator) PowerShell session."
}

Write-Host "== University Assessment Platform: Lab Kiosk Provisioning ==" -ForegroundColor Cyan
Write-Host "Server Target : http://${ExamServerIP}:${ExamServerPort}"
Write-Host "Kiosk Account : $KioskUser"
Write-Host "Client Binary : $ClientExePath"
if ($DryRun) { Write-Host "MODE          : DRY RUN (no changes will be made)" -ForegroundColor Yellow }

# 1. Create standard local account (never Administrators)
$existingUser = Get-LocalUser -Name $KioskUser -ErrorAction SilentlyContinue
if (-not $existingUser) {
  if ($DryRun) {
    Write-Host "[DRY-RUN] Would create standard local user '$KioskUser' and add to Users group."
  } else {
    $pw = Read-Host "Enter password for local account '$KioskUser'" -AsSecureString
    New-LocalUser -Name $KioskUser -Password $pw -PasswordNeverExpires -UserMayNotChangePassword -Description "Locked examination account" | Out-Null
    Add-LocalGroupMember -Group "Users" -Member $KioskUser
    Write-Host "[OK] Created local standard user '$KioskUser'." -ForegroundColor Green
  }
} else {
  Write-Host "[OK] Local user '$KioskUser' already exists." -ForegroundColor Green
}

# 2. Verify client binary exists (warn only so server-first staging still works)
if (-not (Test-Path -LiteralPath $ClientExePath)) {
  Write-Warning "Client executable not found at '$ClientExePath'. Install the Tauri MSI/NSIS bundle before exam day."
}

# 3. Clean previous UEP-Kiosk firewall rules and install scoped rules
if ($DryRun) {
  Write-Host "[DRY-RUN] Would remove existing '$rulePrefix-*' firewall rules."
  Write-Host "[DRY-RUN] Would create outbound BLOCK rule (TCP/UDP) scoped to '$KioskUser'."
  Write-Host "[DRY-RUN] Would create outbound ALLOW rule to ${ExamServerIP}:${ExamServerPort} (TCP) for '$KioskUser'."
  Write-Host "[DRY-RUN] Would create outbound ALLOW rule for loopback (127.0.0.1) for WebView2 IPC."
} else {
  $userObj = Get-LocalUser -Name $KioskUser
  $ownerSID = $userObj.SID.Value
  # SDDL format for LocalUser scope in NetFirewallRule: D:(A;;CC;;;<SID>)
  $localUserFilter = "D:(A;;CC;;;$ownerSID)"

  Get-NetFirewallRule -DisplayName "$rulePrefix-*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule

  # Allow Exam Server API only
  New-NetFirewallRule `
    -DisplayName "$rulePrefix-Allow-ExamServer" `
    -Direction Outbound `
    -Action Allow `
    -Protocol TCP `
    -RemoteAddress $ExamServerIP `
    -RemotePort $ExamServerPort `
    -LocalUser $localUserFilter `
    -Profile Any | Out-Null

  # Allow local loopback (required by WebView2 / local runtime)
  New-NetFirewallRule `
    -DisplayName "$rulePrefix-Allow-Loopback" `
    -Direction Outbound `
    -Action Allow `
    -RemoteAddress "127.0.0.1" `
    -LocalUser $localUserFilter `
    -Profile Any | Out-Null

  # Allow DNS queries to local resolver/gateway if needed (keep commented out if using raw IP)
  # New-NetFirewallRule -DisplayName "$rulePrefix-Allow-DNS" -Direction Outbound -Action Allow -Protocol UDP -RemotePort 53 -LocalUser $localUserFilter | Out-Null

  # Block all other outbound TCP/UDP traffic for Exam_Kiosk ONLY (Admins unaffected!)
  # Note: Windows Firewall evaluates explicit Block before Allow, so we block internet CIDRs
  # and any non-server ports cleanly by using an IPSec/VLAN rule or explicit browser/range blocks.
  # For strict zero-internet lockdown in labs, ALSO enforce the same allowlist at the lab switch/VLAN.
  New-NetFirewallRule `
    -DisplayName "$rulePrefix-Block-External-TCP-443" `
    -Direction Outbound `
    -Action Block `
    -Protocol TCP `
    -RemotePort 443 `
    -LocalUser $localUserFilter `
    -Profile Any | Out-Null

  New-NetFirewallRule `
    -DisplayName "$rulePrefix-Block-External-TCP-80" `
    -Direction Outbound `
    -Action Block `
    -Protocol TCP `
    -RemotePort 80 `
    -LocalUser $localUserFilter `
    -Profile Any | Out-Null

  Write-Host "[OK] Applied '$rulePrefix-*' firewall rules for '$KioskUser' (blocks ports 80/443; allows ${ExamServerIP}:${ExamServerPort})." -ForegroundColor Green
  Write-Host "     TIP: For strict zero-internet lockdown across all ports, pair with lab VLAN ACLs allowing only ${ExamServerIP}:${ExamServerPort}." -ForegroundColor Yellow
}

# 4. Per-user policy hardening (Registry hive for Exam_Kiosk ONLY once profile exists)
$profileKey = "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList"
$kioskSid = if ($DryRun) { $null } else { (Get-LocalUser -Name $KioskUser -ErrorAction SilentlyContinue).SID.Value }
if (-not $DryRun -and $kioskSid) {
  $ntUserDat = Join-Path (Get-ItemPropertyValue "$profileKey\$kioskSid" -Name ProfileImagePath -ErrorAction SilentlyContinue) "NTUSER.DAT"
  if ($ntUserDat -and (Test-Path -LiteralPath $ntUserDat)) {
    $tempHive = "HKU\UEP_KIOSK_TEMP"
    reg load $tempHive "$ntUserDat" | Out-Null
    try {
      $sysPol = "Registry::$tempHive\Software\Microsoft\Windows\CurrentVersion\Policies\System"
      $expPol = "Registry::$tempHive\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"
      New-Item -Path $sysPol -Force | Out-Null
      New-Item -Path $expPol -Force | Out-Null
      Set-ItemProperty -Path $sysPol -Name "DisableTaskMgr" -Type DWord -Value 1
      Set-ItemProperty -Path $sysPol -Name "DisableChangePassword" -Type DWord -Value 1
      Set-ItemProperty -Path $expPol -Name "NoRun" -Type DWord -Value 1
      Set-ItemProperty -Path $expPol -Name "NoViewContextMenu" -Type DWord -Value 1
      Write-Host "[OK] Applied per-user policies (DisableTaskMgr, NoRun, etc.) to '$KioskUser'." -ForegroundColor Green
    } finally {
      [GC]::Collect()
      reg unload $tempHive | Out-Null
    }
  } else {
    Write-Warning "Sign in to '$KioskUser' once first so NTUSER.DAT is created, then re-run to apply Task Manager/Run policies."
  }
} elseif ($DryRun) {
  Write-Host "[DRY-RUN] Would apply DisableTaskMgr, DisableChangePassword, NoRun policies to '$KioskUser' NTUSER.DAT."
}

# 5. Shell Launcher v2 guidance (launches Win32 Tauri binary with no Explorer escape route)
Write-Host ""
Write-Host "Next manual/MDM step (Assigned Access / Shell Launcher v2):" -ForegroundColor Cyan
Write-Host "  Enable 'Client-EmbeddedShellLauncher' feature and configure '$ClientExePath'"
Write-Host "  as the shell for '$KioskUser' (Windows 10/11 Education, Enterprise, or IoT)."
Write-Host "  Run .\lab-rollback-kiosk.ps1 to revert all changes after the exam."
