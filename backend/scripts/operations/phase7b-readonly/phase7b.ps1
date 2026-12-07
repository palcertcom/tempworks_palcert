<#
  TempWorks Phase 7B — read-only assessment launcher (Windows PowerShell 5.1+ / PowerShell 7+).

  Run from the operator's OWN authorized computer, never from CI. See README.md.

    .\phase7b.ps1 -Step check     -Out D:\phase7b-evidence
    .\phase7b.ps1 -Step identify  -Target D:\phase7b-evidence\target.json -Out D:\phase7b-evidence
    .\phase7b.ps1 -Step assess-db -Target D:\phase7b-evidence\target.json -Out D:\phase7b-evidence
    .\phase7b.ps1 -Step provider  -Out D:\phase7b-evidence -Bucket <bucket-name>
    .\phase7b.ps1 -Step storage   -StorageTarget D:\phase7b-evidence\storage-target.json -Out D:\phase7b-evidence
    .\phase7b.ps1 -Step bundle    -Out D:\phase7b-evidence [-OperatorInput D:\phase7b-evidence\operator-input.json]
    .\phase7b.ps1 -Step validate  -Out D:\phase7b-evidence [-ProbePassword]

  Credentials:
    * the database password is asked with a hidden prompt (Read-Host -AsSecureString), put in
      PHASE7B_PGPASSWORD for the ONE node process that needs it, and removed afterwards
      (environment variable deleted, unmanaged copy zeroed). Use -UsePgpass to rely on your own
      %APPDATA%\postgresql\pgpass.conf instead. It is never a command-line argument, never written
      to a file by this script, never printed;
    * the storage key (read-only) is asked the same way for the storage step only.
  Do not run this script inside a transcript (Start-Transcript) or a screen recording.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidateSet('check', 'identify', 'assess-db', 'provider', 'storage', 'bundle', 'validate')][string]$Step,
  [string]$Target,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$StorageTarget,
  [string]$OperatorInput,
  [string]$Bucket,
  [string]$Only,
  [switch]$UsePgpass,
  [switch]$Synthetic,
  [switch]$ProbePassword
)
$ErrorActionPreference = 'Stop'
$Toolkit = $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $Toolkit '..\..\..\..')).Path

function Fail([string]$msg) { Write-Host "REFUSED: $msg" -ForegroundColor Red; exit 3 }

function Assert-Prerequisites {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { Fail 'Node.js 20 or newer is required (https://nodejs.org).' }
  $major = [int]((& node -p 'process.versions.node.split(".")[0]').Trim())
  if ($major -lt 20) { Fail "Node.js $major found; 20 or newer is required." }
  foreach ($m in @('pg', 'typescript', '@aws-sdk/client-s3')) {
    if (-not (Test-Path (Join-Path $RepoRoot "backend\node_modules\$m\package.json"))) { Fail "backend dependency '$m' missing: run 'npm ci' in the backend folder of this checkout first." }
  }
  $outFull = [System.IO.Path]::GetFullPath($Out)
  if ($outFull.StartsWith($RepoRoot, [System.StringComparison]::OrdinalIgnoreCase)) { Fail 'the evidence folder must be OUTSIDE the repository checkout.' }
  if (-not (Test-Path $outFull)) { New-Item -ItemType Directory -Path $outFull | Out-Null }
  foreach ($v in @('PGPASSWORD', 'DATABASE_URL', 'PHASE7B_PGPASSWORD')) {
    if (Test-Path "Env:$v") { Write-Host "note: $v is set in this session; the toolkit ignores it. Consider removing it: Remove-Item Env:$v" -ForegroundColor Yellow }
  }
  return $outFull
}

function Invoke-WithSecret([string]$EnvName, [System.Security.SecureString]$Secret, [scriptblock]$Body) {
  $bstr = [IntPtr]::Zero
  try {
    if ($Secret) {
      $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secret)
      Set-Item -Path "Env:$EnvName" -Value ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr))
    }
    & $Body
  } finally {
    if (Test-Path "Env:$EnvName") { Remove-Item "Env:$EnvName" }
    if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  }
}

function Read-DbPassword {
  if ($UsePgpass) { return $null }
  $s = Read-Host -AsSecureString 'Password of the READ-ONLY database role (hidden; never an application or admin credential)'
  if ($s.Length -eq 0) { Fail 'empty password' }
  return $s
}

$OutFull = Assert-Prerequisites
Push-Location $Toolkit
try {
  switch ($Step) {
    'check' { Write-Host "OK: Node $(& node -v); dependencies present; evidence folder $OutFull is outside the repository." }
    'identify' {
      if (-not $Target) { Fail '-Target is required' }
      $pw = Read-DbPassword
      Invoke-WithSecret 'PHASE7B_PGPASSWORD' $pw { & node assess-db.mjs identify "--target=$Target" "--out=$OutFull"; $script:rc = $LASTEXITCODE }
      exit $script:rc
    }
    'assess-db' {
      if (-not $Target) { Fail '-Target is required' }
      $pw = Read-DbPassword
      Invoke-WithSecret 'PHASE7B_PGPASSWORD' $pw { & node assess-db.mjs identify "--target=$Target" "--out=$OutFull"; $script:rc = $LASTEXITCODE }
      if ($script:rc -ne 0) { exit $script:rc }
      Write-Host ''
      Write-Host 'Compare the database, user and fingerprint above with the target you were authorized to assess.' -ForegroundColor Cyan
      $fp = Read-Host 'Type the fingerprint to confirm (anything else stops here)'
      if ($fp -notmatch '^[0-9a-f]{16}$') { Fail 'fingerprint not confirmed; nothing was assessed.' }
      $env:PHASE7B_CONFIRM_FINGERPRINT = $fp
      try {
        $onlyArg = @(); if ($Only) { $onlyArg = @("--only=$Only") }
        Invoke-WithSecret 'PHASE7B_PGPASSWORD' $pw { & node assess-db.mjs assess "--target=$Target" "--out=$OutFull" @onlyArg; $script:rc = $LASTEXITCODE }
      } finally { Remove-Item Env:PHASE7B_CONFIRM_FINGERPRINT -ErrorAction SilentlyContinue }
      exit $script:rc
    }
    'provider' {
      $a = @("--out=$OutFull"); if ($Bucket) { $a += "--bucket=$Bucket" }; if ($Synthetic) { $a += '--environment=synthetic' }
      & node assess-provider.mjs @a; exit $LASTEXITCODE
    }
    'storage' {
      if (-not $StorageTarget) { Fail '-StorageTarget is required' }
      $id = Read-Host -AsSecureString 'READ-ONLY storage access key id (hidden)'
      $sk = Read-Host -AsSecureString 'READ-ONLY storage secret key (hidden)'
      Invoke-WithSecret 'PHASE7B_S3_ACCESS_KEY_ID' $id { Invoke-WithSecret 'PHASE7B_S3_SECRET_ACCESS_KEY' $sk { & node assess-storage.mjs "--storage=$StorageTarget" "--out=$OutFull"; $script:rc = $LASTEXITCODE } }
      exit $script:rc
    }
    'bundle' {
      $a = @("--out=$OutFull"); if ($OperatorInput) { $a += "--input=$OperatorInput" }
      & node build-bundle.mjs @a; exit $LASTEXITCODE
    }
    'validate' {
      $bundleArg = "--bundle=$(Join-Path $OutFull 'sanitized')"
      if ($ProbePassword) {
        # The value to look for is asked hidden and passed only through the validator's environment.
        $probe = Read-Host -AsSecureString 'Value that must not appear in the bundle, e.g. the database password (hidden)'
        Invoke-WithSecret 'PHASE7B_PROBE_VALUE' $probe { & node validate-bundle.mjs $bundleArg '--probe-env=PHASE7B_PROBE_VALUE'; $script:rc = $LASTEXITCODE }
        exit $script:rc
      }
      & node validate-bundle.mjs $bundleArg; exit $LASTEXITCODE
    }
  }
} finally { Pop-Location }
