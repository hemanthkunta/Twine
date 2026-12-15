# Local development data only. Run under the same Windows account for recovery.
param([ValidateSet('Init','Backup','Verify','Restore','Rehearse')] [string]$Action='Verify',
      [string]$Destination, [string]$Snapshot)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$root=Join-Path $env:LOCALAPPDATA 'Twine\LocalSQLite'
$key=Join-Path $root 'key.dpapi'
$exe=Join-Path $root 'restic.exe'
$repo=Join-Path $root 'repository'
$backend=Join-Path $PSScriptRoot '..\backend'
$runner=Join-Path $PSScriptRoot 'recovery.mjs'
if ($Action -eq 'Init') {
  if (!(Test-Path -LiteralPath $env:TWINE_RESTIC -PathType Leaf)) { throw 'Set TWINE_RESTIC to the Restic executable' }
  if (!(Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Path $root | Out-Null }
  if ((Get-Item -LiteralPath $root).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or (Get-ChildItem -Force -LiteralPath $root)) { throw 'Expected empty backup directory' }
  $acl=[IO.Directory]::GetAccessControl($root)
  $acl.SetAccessRuleProtection($true,$false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  [IO.Directory]::SetAccessControl($root,$acl)
  Copy-Item -LiteralPath $env:TWINE_RESTIC -Destination $exe
  $bytes=New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  [IO.File]::WriteAllBytes($key,[Security.Cryptography.ProtectedData]::Protect($bytes,$null,'CurrentUser'))
}
$work=Join-Path $root ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $work | Out-Null
$password=Join-Path $work 'password'
$saved=@{}
try {
  foreach ($var in (Get-ChildItem Env: | Where-Object Name -Match '^(RESTIC_|TWINE_RESTIC$|TWINE_BACKUP_WORK$)')) {
    $saved[$var.Name]=$var.Value
    [Environment]::SetEnvironmentVariable($var.Name,$null)
  }
  $env:RESTIC_REPOSITORY=$repo
  $env:RESTIC_PASSWORD_FILE=$password
  $env:TWINE_RESTIC=$exe
  $env:TWINE_BACKUP_WORK=$work
  $secret=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($key),$null,'CurrentUser')
  [IO.File]::WriteAllText($password,[Convert]::ToBase64String($secret))
  if ($Action -eq 'Init') {
    & $exe --no-cache init
    if ($LASTEXITCODE) { throw 'Repository initialization failed' }
  }
  if ($Action -in 'Init','Backup') {
    & node $runner backup (Join-Path $backend 'messaging.db') (Join-Path $backend 'uploads')
    if ($LASTEXITCODE) { throw 'Backup failed' }
  }
  if ($Action -eq 'Restore') {
    if (!$Destination -or $Snapshot -cnotmatch '^[a-f0-9]{64}$') { throw 'Specify a full snapshot ID and new destination' }
    & node $runner restore $Snapshot $Destination
  } elseif ($Action -eq 'Rehearse') {
    & node $runner rehearse twine-sqlite 24
  } else {
    & node $runner verify twine-sqlite 24
  }
  if ($LASTEXITCODE) { throw 'Recovery verification failed' }
} finally {
  foreach ($name in 'RESTIC_REPOSITORY','RESTIC_PASSWORD_FILE','TWINE_RESTIC','TWINE_BACKUP_WORK') {
    [Environment]::SetEnvironmentVariable($name,$null)
  }
  foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name,$saved[$name]) }
  [IO.File]::Delete($password)
  [IO.Directory]::Delete($work)
}
