<#
.SYNOPSIS
  Reverts kiosk firewall rules and per-user policies applied by lab-provision-kiosk.ps1.

.EXAMPLE
  .\lab-rollback-kiosk.ps1
  .\lab-rollback-kiosk.ps1 -RemoveUser
#>
[CmdletBinding()]
param(
  [string]$KioskUser = "Exam_Kiosk",
  [switch]$RemoveUser,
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

Write-Host "== University Assessment Platform: Lab Kiosk Rollback ==" -ForegroundColor Cyan

# 1. Remove firewall rules
if ($DryRun) {
  Write-Host "[DRY-RUN] Would remove all firewall rules matching '$rulePrefix-*'."
} else {
  $rules = Get-NetFirewallRule -DisplayName "$rulePrefix-*" -ErrorAction SilentlyContinue
  if ($rules) {
    $rules | Remove-NetFirewallRule
    Write-Host "[OK] Removed $($rules.Count) '$rulePrefix-*' firewall rule(s)." -ForegroundColor Green
  } else {
    Write-Host "[OK] No '$rulePrefix-*' firewall rules found." -ForegroundColor Green
  }
}

# 2. Restore per-user policies on Exam_Kiosk
$userObj = Get-LocalUser -Name $KioskUser -ErrorAction SilentlyContinue
if ($userObj -and -not $DryRun) {
  $profilePath = Get-ItemPropertyValue "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($userObj.SID.Value)" -Name ProfileImagePath -ErrorAction SilentlyContinue
  $ntUserDat = if ($profilePath) { Join-Path $profilePath "NTUSER.DAT" } else { $null }
  if ($ntUserDat -and (Test-Path -LiteralPath $ntUserDat)) {
    $tempHive = "HKU\UEP_KIOSK_TEMP"
    reg load $tempHive "$ntUserDat" | Out-Null
    try {
      $sysPol = "Registry::$tempHive\Software\Microsoft\Windows\CurrentVersion\Policies\System"
      $expPol = "Registry::$tempHive\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"
      Remove-ItemProperty -Path $sysPol -Name "DisableTaskMgr" -ErrorAction SilentlyContinue
      Remove-ItemProperty -Path $sysPol -Name "DisableChangePassword" -ErrorAction SilentlyContinue
      Remove-ItemProperty -Path $expPol -Name "NoRun" -ErrorAction SilentlyContinue
      Remove-ItemProperty -Path $expPol -Name "NoViewContextMenu" -ErrorAction SilentlyContinue
      Write-Host "[OK] Restored Task Manager, Run, and Explorer policies for '$KioskUser'." -ForegroundColor Green
    } finally {
      [GC]::Collect()
      reg unload $tempHive | Out-Null
    }
  }
} elseif ($DryRun) {
  Write-Host "[DRY-RUN] Would restore Task Manager, Run, and Explorer policies for '$KioskUser'."
}

# 3. Optionally remove local kiosk account
if ($RemoveUser) {
  if ($DryRun) {
    Write-Host "[DRY-RUN] Would remove local user '$KioskUser'."
  } elseif ($userObj) {
    Remove-LocalUser -Name $KioskUser
    Write-Host "[OK] Removed local user '$KioskUser'." -ForegroundColor Green
  }
}

Write-Host "Rollback complete." -ForegroundColor Cyan
