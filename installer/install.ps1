param(
  [string]$Version = $(if ($env:NOTCH_VERSION) { $env:NOTCH_VERSION } else { "latest" }),
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$RemainingArgs
)

for ($i = 0; $i -lt $RemainingArgs.Count; $i++) {
  $arg = $RemainingArgs[$i]
  if ($arg -eq "--version" -and ($i + 1) -lt $RemainingArgs.Count) {
    $Version = $RemainingArgs[$i + 1]
    $i++
  } elseif ($arg -like "--version=*") {
    $Version = $arg.Substring(10)
  }
}

$ErrorActionPreference = "Stop"

$Repo = "notch-io/notch"
$InstallDir = if ($env:NOTCH_INSTALL_DIR) {
  $env:NOTCH_INSTALL_DIR
} else {
  Join-Path $env:LOCALAPPDATA "Programs\notch"
}

$Arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
if ($Arch -ne "X64") {
  throw "Unsupported Windows architecture: $Arch (only x64 is currently published)"
}

$Asset = "notch-windows-x64.exe"

if ($Version -eq "latest") {
  $BaseUrl = "https://github.com/$Repo/releases/latest/download"
} else {
  $Tag = if ($Version.StartsWith("v")) { $Version } else { "v$Version" }
  $BaseUrl = "https://github.com/$Repo/releases/download/$Tag"
}
$Url = "$BaseUrl/$Asset"
$SumsUrl = "$BaseUrl/SHA256SUMS.txt"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$Dest = Join-Path $InstallDir "notch.exe"
$TmpFile = Join-Path $InstallDir ("notch.tmp." + [guid]::NewGuid().ToString("N") + ".exe")
$TmpSums = Join-Path $InstallDir ("notch.sums." + [guid]::NewGuid().ToString("N") + ".txt")

Write-Host "Downloading $Asset from $Url..."
try {
  Invoke-WebRequest -Uri $Url -OutFile $TmpFile -UseBasicParsing
  Invoke-WebRequest -Uri $SumsUrl -OutFile $TmpSums -UseBasicParsing
  $SumLine = Get-Content $TmpSums | Where-Object { $_ -match "\s+$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $SumLine) {
    throw "Checksum for $Asset not found in SHA256SUMS.txt"
  }
  $ExpectedHash = ($SumLine -split "\s+")[0].ToLowerInvariant()
  $ActualHash = (Get-FileHash -Path $TmpFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($ActualHash -ne $ExpectedHash) {
    throw "SHA-256 mismatch for $Asset (expected $ExpectedHash, got $ActualHash)"
  }
  Move-Item -Force -Path $TmpFile -Destination $Dest
} finally {
  if (Test-Path $TmpFile) {
    Remove-Item -Force $TmpFile -ErrorAction SilentlyContinue
  }
  if (Test-Path $TmpSums) {
    Remove-Item -Force $TmpSums -ErrorAction SilentlyContinue
  }
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
$PathEntries = if ($UserPath) { $UserPath.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries) } else { @() }

if ($PathEntries -notcontains $InstallDir) {
  $NewUserPath = if ($UserPath) { "$UserPath;$InstallDir" } else { $InstallDir }
  [Environment]::SetEnvironmentVariable("Path", $NewUserPath, "User")
  $env:Path = "$env:Path;$InstallDir"
  Write-Host "Added $InstallDir to your User PATH."
}

Write-Host "Installed notch to $Dest"
Write-Host "Run 'notch help' to get started."
