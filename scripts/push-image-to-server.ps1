# Builds the PTZ Vision Proxy image on this PC, uploads it to a home-lab server over SSH, restarts
# the Dockge stack there, smoke-tests it and rolls back automatically on failure. No registry involved.
#
#   .\scripts\push-image-to-server.ps1 -RemoteHost 192.168.1.50 -RemoteUser me   # deploy a new build
#   .\scripts\push-image-to-server.ps1 -CopyData                                  # first move: also upload data\ and references\
#   .\scripts\push-image-to-server.ps1 -Rollback                                  # go back to the image that ran before
#
# To avoid typing the same options every time, put them in deploy.local.psd1 in the project folder
# (git ignores it), for example:
#   @{ RemoteHost = "192.168.1.50"; RemoteUser = "me"; RemoteStackDirectory = "/opt/stacks/ptz-vision-proxy" }
# Options given on the command line win over the file.
#
# Before the first run, create the stack in Dockge: paste deploy\compose.yml and your .env
# (see deploy\.env.example), save it WITHOUT deploying, and run: sudo chmod 600 <stack>/.env
param(
    [string]$ImageName = "ptz-vision-proxy:latest",
    [string]$RemoteHost,
    [string]$RemoteUser,
    [string]$RemoteStackDirectory = "/opt/stacks/ptz-vision-proxy",
    [string]$RemoteService = "ptz-vision-proxy",
    [string]$KeyFilePath = (Join-Path $HOME ".ssh\id_ed25519"),
    # The server's CPU: linux/amd64 for a normal PC/NUC, linux/arm64 for a Raspberry Pi.
    [string]$Platform = "linux/amd64",
    [switch]$CopyData,
    [switch]$Rollback
)

$ErrorActionPreference = "Stop"

function Invoke-ExternalCommand {
    param(
        [Parameter(Mandatory = $true)]
        [string]$FilePath,

        [Parameter(Mandatory = $true)]
        [string[]]$ArgumentList
    )

    & $FilePath @ArgumentList

    if ($LASTEXITCODE -ne 0) {
        throw "Command failed: $FilePath $($ArgumentList -join ' ')"
    }
}

$projectRoot = Split-Path -Parent $PSScriptRoot

# Personal defaults (server address, user, ...) from deploy.local.psd1; command-line options win.
$localConfigPath = Join-Path $projectRoot "deploy.local.psd1"
if (Test-Path $localConfigPath) {
    $localConfig = Import-PowerShellDataFile $localConfigPath
    foreach ($name in @('ImageName', 'RemoteHost', 'RemoteUser', 'RemoteStackDirectory', 'RemoteService', 'KeyFilePath', 'Platform')) {
        if ($localConfig.ContainsKey($name) -and -not $PSBoundParameters.ContainsKey($name)) {
            Set-Variable -Name $name -Value $localConfig[$name]
        }
    }
}
if ([string]::IsNullOrWhiteSpace($RemoteHost) -or [string]::IsNullOrWhiteSpace($RemoteUser)) {
    throw "Tell the script where to deploy: -RemoteHost <server> -RemoteUser <ssh user>, or put them in $localConfigPath"
}
$sshPath = (Get-Command ssh -ErrorAction Stop).Source
$scpPath = (Get-Command scp -ErrorAction Stop).Source
$sshOptions = @('-i', $KeyFilePath, '-o', 'StrictHostKeyChecking=accept-new')
$remoteTarget = "${RemoteUser}@${RemoteHost}"
$localArchivePath = Join-Path $env:TEMP "ptz-vision-proxy-image.tar"
$localDataPath = Join-Path $env:TEMP "ptz-vision-proxy-data.tgz"
$remoteArchivePath = "/tmp/ptz-vision-proxy-image.tar"
$remoteDataPath = "/tmp/ptz-vision-proxy-data.tgz"
$remoteScriptPath = "/tmp/ptz-vision-proxy-remote-deploy.sh"
$remoteDeployScript = Join-Path $PSScriptRoot "remote-deploy.sh"

if (-not (Test-Path $KeyFilePath)) {
    throw "SSH private key not found at $KeyFilePath"
}

Push-Location $projectRoot
try {
    if ($Rollback) {
        Write-Host "Uploading the deploy script to the server..."
        Invoke-ExternalCommand -FilePath $scpPath -ArgumentList ($sshOptions + @($remoteDeployScript, "${remoteTarget}:$remoteScriptPath"))
        Write-Host "Rolling back on the server (sudo will ask for your password on the server)..."
        $remoteCommand = "sudo sh '$remoteScriptPath' rollback '$RemoteStackDirectory' '$RemoteService'; status=`$?; rm -f '$remoteScriptPath'; exit `$status"
        Invoke-ExternalCommand -FilePath $sshPath -ArgumentList (@('-tt') + $sshOptions + @($remoteTarget, $remoteCommand))
        Write-Host "Rollback complete."
        return
    }

    foreach ($path in @($localArchivePath, $localDataPath)) {
        if (Test-Path $path) { Remove-Item $path -Force }
    }

    # The version baked into the image; the smoke test checks the server runs exactly this build.
    $buildVersion = (Get-Date).ToUniversalTime().ToString("yyyyMMdd-HHmmss")
    if (Test-Path (Join-Path $projectRoot ".git")) {
        # --quiet: no error (and no commit id) in a repository that has no commits yet.
        $sha = git rev-parse --quiet --verify --short=12 HEAD
        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($sha)) {
            $sha = $sha.Trim()
            if (-not [string]::IsNullOrEmpty((git status --porcelain))) { $sha = "$sha-dirty" }
            $buildVersion = "$sha-$buildVersion"
        }
    }

    Write-Host "Building $ImageName ($buildVersion, $Platform)..."
    docker buildx build --pull --platform $Platform --target runtime `
        --build-arg "APP_VERSION=$buildVersion" `
        --output "type=docker,dest=$localArchivePath" -t $ImageName .
    if ($LASTEXITCODE -ne 0) {
        throw "Docker image build failed."
    }

    $remoteDataArgument = "''"
    if ($CopyData) {
        if (-not (Test-Path "data\ptzvision.db")) {
            throw "-CopyData: there is no data\ptzvision.db in $projectRoot to copy."
        }
        # Only one copy of the app may drive the cameras, and SQLite must not change while it is copied.
        $running = docker compose ps --status running -q 2>$null
        if (-not [string]::IsNullOrWhiteSpace(($running | Out-String))) {
            Write-Host "Stopping the app on this PC (the server takes over the cameras)..."
            Invoke-ExternalCommand -FilePath "docker" -ArgumentList @('compose', 'stop')
        }
        Write-Host "Packing data\ and references\..."
        # Windows' own bsdtar: a GNU tar earlier in PATH (Git for Windows) cannot write to C:\ paths.
        Invoke-ExternalCommand -FilePath (Join-Path $env:SystemRoot "System32\tar.exe") -ArgumentList @('-czf', $localDataPath, '--exclude=data/backups', 'data', 'references')
        $remoteDataArgument = "'$remoteDataPath'"
    }

    Write-Host "Uploading the image and the deploy script to the server..."
    Invoke-ExternalCommand -FilePath $scpPath -ArgumentList ($sshOptions + @($localArchivePath, "${remoteTarget}:$remoteArchivePath"))
    Invoke-ExternalCommand -FilePath $scpPath -ArgumentList ($sshOptions + @($remoteDeployScript, "${remoteTarget}:$remoteScriptPath"))
    if ($CopyData) {
        Write-Host "Uploading data\ and references\..."
        Invoke-ExternalCommand -FilePath $scpPath -ArgumentList ($sshOptions + @($localDataPath, "${remoteTarget}:$remoteDataPath"))
    }

    Write-Host "Restarting the stack on the server (sudo will ask for your password on the server)..."
    # sudo prompts on the remote terminal, so the password never appears in a command line.
    $remoteCommand = "sudo sh '$remoteScriptPath' load '$remoteArchivePath' '$RemoteStackDirectory' '$ImageName' '$buildVersion' '$RemoteService' $remoteDataArgument; status=`$?; rm -f '$remoteScriptPath'; exit `$status"
    Invoke-ExternalCommand -FilePath $sshPath -ArgumentList (@('-tt') + $sshOptions + @($remoteTarget, $remoteCommand))

    Write-Host "Server deployment complete: http://${RemoteHost}:8080 (or the PTZ_WEB_PORT set in the stack's .env)."
}
finally {
    Pop-Location
    foreach ($path in @($localArchivePath, $localDataPath)) {
        if (Test-Path $path) { Remove-Item $path -Force }
    }
}
