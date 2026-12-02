@echo off
setlocal DisableDelayedExpansion
title Gerga Cuts - Raspored termina
pushd "%~dp0" || exit /b 1
chcp 65001 >nul

set "GERGA_NODE="
for %%I in (node.exe) do set "GERGA_NODE=%%~$PATH:I"
if defined GERGA_NODE (
  "%GERGA_NODE%" -e "require('node:sqlite')" >nul 2>&1 && goto show_bookings
)

set "GERGA_NODE=%ProgramFiles%\WindowsApps\OpenAI.CodexPrimaryRuntime.v26-1201-1055-0_26.1201.1055.0_x64__3k8sg7r9htsxt\dependencies\node\bin\node.exe"
if exist "%GERGA_NODE%" goto show_bookings

for /d %%D in ("%ProgramFiles%\WindowsApps\OpenAI.CodexPrimaryRuntime.*") do (
  if exist "%%~fD\dependencies\node\bin\node.exe" (
    set "GERGA_NODE=%%~fD\dependencies\node\bin\node.exe"
    goto show_bookings
  )
)

echo Za pregled termina potreban je Node.js 22.13 ili noviji.
set "GERGA_EXIT=1"
goto finish

:show_bookings
if /i "%~1"=="--terminal" goto show_terminal
"%GERGA_NODE%" open-owner.js
set "GERGA_EXIT=%ERRORLEVEL%"
if not "%GERGA_EXIT%"=="0" goto finish
popd
exit /b 0

:show_terminal
"%GERGA_NODE%" server.js --bookings
set "GERGA_EXIT=%ERRORLEVEL%"

:finish
popd
echo.
echo Pritisni bilo koji taster da zatvoris raspored.
pause >nul
exit /b %GERGA_EXIT%
