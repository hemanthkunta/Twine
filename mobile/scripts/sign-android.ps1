param(
    [Parameter(Mandatory)][string]$UnsignedApk,
    [switch]$InitializeKey
)
$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1"
$tools = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0'
$signer = Join-Path $tools 'apksigner.bat'
$inputFile = (Resolve-Path -LiteralPath $UnsignedApk).Path
$keyDir = Join-Path $env:LOCALAPPDATA 'Twine\AndroidSigning'
$store = Join-Path $keyDir 'twine.p12'
$passwordFile = Join-Path $keyDir 'password.dpapi'
$outputDir = Join-Path $PSScriptRoot '..\dist'
$apk = Join-Path $outputDir 'Twine.apk'
if (Test-Path -LiteralPath $apk) { throw 'Archive the previous candidate before signing.' }
if (!(Test-Path -LiteralPath $signer)) { throw 'Android build tools 36.0.0 required.' }
$manifest = & (Join-Path $tools 'aapt.exe') dump badging $inputFile
if ($LASTEXITCODE -ne 0 -or $manifest[0] -notmatch "^package: name='app\.twine\.messaging'" -or
    ($manifest -match 'application-debuggable|SYSTEM_ALERT_WINDOW')) { throw 'Unexpected package, overlay permission or debuggable APK.' }
$tree = & (Join-Path $tools 'aapt.exe') dump xmltree $inputFile AndroidManifest.xml
if ($LASTEXITCODE -ne 0 -or ($tree -match 'firebase') -or
    !($tree -match 'app.twine.alerts.TwineCheckJob') -or !($tree -match 'allowBackup.*0x0$')) {
    throw 'Review Android backup policy and notification services.'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($inputFile)
try {
    $entry = $archive.GetEntry('assets/index.android.bundle')
    if (!$entry) { throw 'Missing Android bundle.' }
    $reader = [IO.StreamReader]::new($entry.Open(),[Text.Encoding]::ASCII)
    try { $bundle = $reader.ReadToEnd() } finally { $reader.Dispose() }
    if (!$bundle.Contains('https://twine-app.azurewebsites.net/api') -or
        !$bundle.Contains('wss://twine-app.azurewebsites.net/ws') -or
        $bundle.Contains('127.0.0.1:14601')) { throw 'Review mobile API and WebSocket addresses.' }
    foreach ($dex in $archive.Entries) {
        if ($dex.Name -notmatch '^classes\d*\.dex$') { continue }
        $reader = [IO.StreamReader]::new($dex.Open(),[Text.Encoding]::ASCII)
        try {
            if ($reader.ReadToEnd().Contains('Lcom/google/firebase/')) { throw 'Unexpected Firebase reference.' }
        } finally { $reader.Dispose() }
    }
} finally { $archive.Dispose() }
try {
    $ErrorActionPreference = 'Continue'
    $check = & $signer verify $inputFile 2>&1
    $unsigned = $LASTEXITCODE -eq 1 -and ($check -match 'Missing META-INF/MANIFEST.MF|No signatures|not signed')
} finally { $ErrorActionPreference = 'Stop' }
if (!$unsigned) { throw "Expected unsigned release input. $check" }
New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
try {
    if ($InitializeKey) {
        if (Test-Path -LiteralPath $keyDir) {
            $folder = Get-Item -LiteralPath $keyDir
            if (!$folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                (Get-ChildItem -LiteralPath $keyDir -Force)) { throw 'Signing directory in use. Never replace a signing key.' }
        } else { New-Item -ItemType Directory -Path $keyDir | Out-Null }
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        & icacls.exe $keyDir /inheritance:r /grant:r "*${sid}:(OI)(CI)F" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not restrict key directory.' }
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $env:TWINE_SIGN_PASS = [Convert]::ToBase64String($bytes)
        [Array]::Clear($bytes,0,$bytes.Length)
        ConvertTo-SecureString $env:TWINE_SIGN_PASS -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content -LiteralPath $passwordFile
        & keytool.exe -genkeypair -keystore $store -storetype PKCS12 -storepass:env TWINE_SIGN_PASS -alias twine -keyalg RSA -keysize 4096 -validity 12000 -dname 'CN=Twine Android'
        if ($LASTEXITCODE -ne 0) { throw 'Key generation failed.' }
    } else {
        $secret = Get-Content -LiteralPath $passwordFile | ConvertTo-SecureString
        $env:TWINE_SIGN_PASS = [Net.NetworkCredential]::new('', $secret).Password
    }
    & $signer sign --ks $store --ks-key-alias twine --ks-pass env:TWINE_SIGN_PASS --out $apk $inputFile
    if ($LASTEXITCODE -ne 0) { throw 'APK signing failed.' }
} finally {
    Remove-Item Env:TWINE_SIGN_PASS -ErrorAction SilentlyContinue
}
& $signer verify --verbose --print-certs $apk
if ($LASTEXITCODE -ne 0) { throw 'Signature verification failed.' }
$stream = [IO.File]::OpenRead($apk)
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant()
    Write-Output "SHA256 $digest $apk"
} finally { $stream.Dispose(); $sha.Dispose() }
