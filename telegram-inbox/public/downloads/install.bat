@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "NAME=ailis-agent-win-x64-1.5.1.zip"
set "URL=https://ailis.cc.cd/downloads/ailis-agent-win-x64-1.5.1.zip"
set "WANT=62741cacd67fa27a52e641e847f22c4667324bf965c9b6b27f5f41d17fc741db"
set "TOTAL=157944271"

where curl.exe >nul 2>nul
if errorlevel 1 (
  echo 这台电脑没有 curl.exe（Windows 10 1803 以上才有）。请改用网页上的分卷下载。
  pause
  exit /b 1
)

echo 正在下载 AILIS 客服端 1.5.1（约 151 MB）。
echo 网络断了会自动续传，可以放着不管。
set /a TRY=0
:again
set /a TRY+=1
if %TRY% GTR 60 goto giveup
curl.exe -L -C - --connect-timeout 20 --speed-time 60 --speed-limit 2048 -o "%NAME%" "%URL%"
for %%A in ("%NAME%") do set "SIZE=%%~zA"
if "%SIZE%"=="%TOTAL%" goto verify
if not "%SIZE%"=="" if %SIZE% GTR %TOTAL% (
  echo 本地那个文件比安装包还大，删掉重新下载……
  del /q "%NAME%" >nul 2>nul
)
echo 第 %TRY% 次中断，已下载 %SIZE% / %TOTAL% 字节，3 秒后续传……
timeout /t 3 >nul
goto again

:verify
echo 下载完成，正在校验并解压……
powershell -NoProfile -Command "$h=(Get-FileHash -Algorithm SHA256 '%NAME%').Hash.ToLower(); if ($h -ne '%WANT%') { Write-Host ('校验失败，实际 SHA256：' + $h); exit 1 }; Expand-Archive -LiteralPath '%NAME%' -DestinationPath '.' -Force; Write-Host '校验通过，已解压完成'; Start-Process (Join-Path (Get-Location) 'AILIS客服端')"
if errorlevel 1 goto verifyfail
del /q "%NAME%" >nul 2>nul
echo 完成，桌面上已经有 AILIS客服端 文件夹了。
pause
exit /b 0

:verifyfail
echo 校验或解压失败，请删掉 %NAME% 后重新运行本文件。
pause
exit /b 1

:giveup
echo 连续 60 次中断，请换网络后重试，或用网页上的分卷下载。
pause
exit /b 1
