@echo off
setlocal
title Snapchat CDP bridge - keep this window open

REM ===== edit only these lines =====
set "SSH_KEY=%~dp0snap-cdp.key"
set "SSH_HOST=admin@47.254.194.57"
set "CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe"
REM Optional egress proxy, uncomment and fill in if Snapchat must see another IP:
REM set "PROXY=--proxy-server=http://user:pass@1.2.3.4:8080"
set "PROXY="
REM ==================================

set "PROFILE=%~dp0chrome-profile"
set "LOG=%~dp0snap-cdp.log"

where ssh.exe >nul 2>&1
if errorlevel 1 (
  echo [ERROR] ssh.exe not found. Install "OpenSSH Client" from Windows optional features.
  pause
  exit /b 1
)
if not exist "%SSH_KEY%" (
  echo [ERROR] private key not found: %SSH_KEY%
  pause
  exit /b 1
)

echo [%date% %time%] --- start --- >> "%LOG%"

netstat -ano | findstr /r /c:"127.0.0.1:9222 .*LISTENING" >nul
if errorlevel 1 (
  echo [%date% %time%] launching chrome >> "%LOG%"
  start "" "%CHROME%" --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1 ^
    --user-data-dir="%PROFILE%" --no-first-run --no-default-browser-check ^
    --window-size=1000,700 --mute-audio --disable-backgrounding-occluded-windows ^
    --disable-renderer-backgrounding --disable-background-timer-throttling ^
    --disable-features=Translate --blink-settings=imagesEnabled=false %PROXY% about:blank
  timeout /t 6 /nobreak >nul
) else (
  echo [%date% %time%] chrome already listening on 9222 >> "%LOG%"
)

:tunnel
echo [%date% %time%] tunnel connecting >> "%LOG%"
ssh -N -R 9222:127.0.0.1:9222 -i "%SSH_KEY%" ^
  -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=20 -o ServerAliveCountMax=3 ^
  -o ExitOnForwardFailure=yes -o ConnectTimeout=15 %SSH_HOST%
echo [%date% %time%] tunnel closed, retry in 10s >> "%LOG%"
timeout /t 10 /nobreak >nul
goto tunnel
