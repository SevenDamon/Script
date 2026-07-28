param(
    [Parameter(Position = 0)]
    [string]$InputPath,

    [switch]$NonInteractive
)

$ErrorActionPreference = "Stop"
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

function Show-Result {
    param(
        [string]$Message,
        [string]$Title,
        [ValidateSet("Info", "Error")]
        [string]$Kind = "Info"
    )

    if ($NonInteractive) {
        if ($Kind -eq "Error") { Write-Host "ERROR: $Message" -ForegroundColor Red }
        else { Write-Host $Message }
        return
    }

    Add-Type -AssemblyName System.Windows.Forms
    $icon = if ($Kind -eq "Error") {
        [System.Windows.Forms.MessageBoxIcon]::Error
    } else {
        [System.Windows.Forms.MessageBoxIcon]::Information
    }
    [void][System.Windows.Forms.MessageBox]::Show(
        $Message,
        $Title,
        [System.Windows.Forms.MessageBoxButtons]::OK,
        $icon
    )
}

try {
    if ([string]::IsNullOrWhiteSpace($InputPath)) {
        if ($NonInteractive) { throw "Non-interactive mode requires -InputPath." }
        Add-Type -AssemblyName System.Windows.Forms
        $dialog = New-Object System.Windows.Forms.OpenFileDialog
        $dialog.Title = "选择纯色背景的数字人视频"
        $dialog.Filter = "视频文件|*.mp4;*.mov;*.mkv;*.avi;*.webm;*.m4v|所有文件|*.*"
        $dialog.Multiselect = $false
        if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
            exit 2
        }
        $InputPath = $dialog.FileName
    }

    $resolvedInput = (Resolve-Path -LiteralPath $InputPath).Path
    if (-not (Test-Path -LiteralPath $resolvedInput -PathType Leaf)) {
        throw "输入视频不存在：$resolvedInput"
    }

    $node = Get-Command node -ErrorAction Stop
    [void](Get-Command ffmpeg -ErrorAction Stop)
    [void](Get-Command ffprobe -ErrorAction Stop)

    $sourceDirectory = Split-Path -Parent $resolvedInput
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($resolvedInput)
    $outputDirectory = Join-Path $sourceDirectory "$stem-transparent"
    [void](New-Item -ItemType Directory -Path $outputDirectory -Force)
    $logPath = Join-Path $outputDirectory "conversion.log"
    $ffmpegLogPath = Join-Path $outputDirectory "ffmpeg-details.log"

    Write-Host "Input:  $resolvedInput"
    Write-Host "Output: $outputDirectory"
    Write-Host "Log:    $logPath"
    Write-Host ""

    Push-Location $scriptRoot
    try {
        $previousErrorAction = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            & $node.Source ".\convert.mjs" `
                --input $resolvedInput `
                --out-dir $outputDirectory `
                --formats "mov,gif" 2> $ffmpegLogPath | Tee-Object -FilePath $logPath
            $conversionExitCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $previousErrorAction
        }
    } finally {
        Pop-Location
    }

    Add-Content -LiteralPath $logPath -Value "`r`n===== FFmpeg details =====" -Encoding UTF8
    if (Test-Path -LiteralPath $ffmpegLogPath) {
        Get-Content -LiteralPath $ffmpegLogPath | Add-Content -LiteralPath $logPath -Encoding UTF8
    }

    if ($conversionExitCode -ne 0) {
        if (Test-Path -LiteralPath $ffmpegLogPath) {
            Write-Host ""
            Write-Host "FFmpeg 最后输出：" -ForegroundColor Yellow
            Get-Content -LiteralPath $ffmpegLogPath -Tail 30 | ForEach-Object { Write-Host $_ }
        }
        throw "转换失败，错误码 $conversionExitCode。日志：$logPath"
    }

    if (-not $NonInteractive) {
        Start-Process explorer.exe -ArgumentList $outputDirectory
    }
    Show-Result `
        -Title "透明视频转换完成" `
        -Message "转换完成。`n`n输出目录：`n$outputDirectory`n`n请先检查 white-dark 边缘预览和 matte 蒙版。"
    exit 0
} catch {
    $message = $_.Exception.Message
    Show-Result -Title "透明视频转换失败" -Message $message -Kind Error
    exit 1
}
