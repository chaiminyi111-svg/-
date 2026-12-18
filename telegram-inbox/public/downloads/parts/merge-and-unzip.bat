@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set NAME=ailis-agent-win-x64-1.5.1.zip
set WANT=62741cacd67fa27a52e641e847f22c4667324bf965c9b6b27f5f41d17fc741db
echo 正在合并分卷...
copy /b ailis-agent-win-x64-1.5.1.zip.part1+ailis-agent-win-x64-1.5.1.zip.part2+ailis-agent-win-x64-1.5.1.zip.part3 %NAME% >nul
if errorlevel 1 goto fail
echo 正在校验并解压...
powershell -NoProfile -Command "$h=(Get-FileHash -Algorithm SHA256 '%NAME%').Hash.ToLower(); if ($h -ne '%WANT%') { Write-Host ('校验失败，实际 SHA256：' + $h); exit 1 }; Expand-Archive -LiteralPath '%NAME%' -DestinationPath '.' -Force; Write-Host '校验通过，已解压完成'; Start-Process (Join-Path (Get-Location) 'ailis')"
if errorlevel 1 goto fail
del /q %NAME%
echo 完成，双击 ailis.exe 即可使用。
pause
exit /b 0
:fail
echo.
echo 合并或校验失败：请确认 3 个分卷和本文件在同一个文件夹，然后重新运行本文件。
pause
exit /b 1
