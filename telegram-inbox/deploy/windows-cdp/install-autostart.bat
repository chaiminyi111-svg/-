@echo off
setlocal
set "TASK=SnapchatCDP"
schtasks /query /tn "%TASK%" >nul 2>&1
if not errorlevel 1 (
  echo Task "%TASK%" already exists, replacing it.
  schtasks /delete /tn "%TASK%" /f >nul
)
schtasks /create /tn "%TASK%" /tr "\"%~dp0snap-cdp.bat\"" /sc onlogon /delay 0000:30 /f
if errorlevel 1 (
  echo [ERROR] failed to create the scheduled task.
) else (
  echo Done. "%TASK%" will start at every logon.
  echo Remove it later with:  schtasks /delete /tn "%TASK%" /f
)
pause
