param([Parameter(Mandatory)][string]$BuildRoot, [switch]$FetchDependencies)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ($BuildRoot -notmatch '^[A-Za-z]:\\[a-zA-Z0-9_-]+\\[a-zA-Z0-9_-]+$' -or
    (Test-Path -LiteralPath $BuildRoot)) {
    throw 'Choose a new short path such as D:\tmp\twrc02.'
}
if (!(Test-Path "$source\node_modules\expo\bin\cli")) { throw 'Install locked mobile dependencies first.' }
& robocopy.exe $source $BuildRoot /E /XJ /R:1 /W:1 /XD .expo .claude "$source\dist" "$source\android" "$source\ios" /XF .env .env.* *.apk *.out *.jks *.p12 *.keystore /NFL /NDL /NP /MT:8
if ($LASTEXITCODE -gt 7) { throw 'Failed to create isolated build tree.' }
Push-Location $BuildRoot
try {
    Get-ChildItem Env:EXPO_PUBLIC_* | ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
    $env:NODE_ENV = 'production'
    $env:EXPO_NO_DOTENV = '1'
    $env:EXPO_OFFLINE = '1'
    $env:CI = '1'
    $env:EXPO_PUBLIC_API_BASE_URL = 'https://twine-app.azurewebsites.net/api'
    $env:EXPO_PUBLIC_WS_URL = 'wss://twine-app.azurewebsites.net/ws'
    $env:JAVA_TOOL_OPTIONS = '-XX:ActiveProcessorCount=4'
    & node.exe node_modules/expo/bin/cli prebuild --platform android --no-install
    if ($LASTEXITCODE -ne 0) { throw 'Expo prebuild failed.' }
    Set-Location android
    $file = (Resolve-Path 'app\build.gradle').Path
    $gradle = [IO.File]::ReadAllText($file)
    $pattern = '(?ms)(^\s*release\s*\{[^{}]*?)signingConfig signingConfigs\.debug'
    if ([regex]::Matches($gradle,$pattern).Count -ne 1) { throw 'Unexpected release signing configuration.' }
    [IO.File]::WriteAllText($file,($gradle -replace $pattern,'${1}signingConfig null'))
    $flags = @('--max-workers=3','-PreactNativeArchitectures=arm64-v8a','--console=plain')
    if (!$FetchDependencies) { $flags += '--offline' }
    & .\gradlew.bat :app:assembleRelease @flags
    if ($LASTEXITCODE -ne 0) { throw 'Android build failed.' }
    (Resolve-Path 'app\build\outputs\apk\release\app-release-unsigned.apk').Path
} finally { Pop-Location }
