@echo off
setlocal

REM Renewal Analytics - local launcher.
REM
REM Usage:
REM   run.bat
REM       Processes data\input.xlsx (the default location).
REM   run.bat "C:\path\to\your\file.xlsx"
REM       Processes the specified file instead.
REM
REM No server, no localhost port, no network access - see README.md.

REM Resolve this script's own directory, so it works correctly
REM regardless of the caller's current directory (e.g. double-clicking
REM this file from Windows Explorer doesn't guarantee any particular
REM working directory).
set "SCRIPT_DIR=%~dp0"

REM Find a Python 3 interpreter. Prefer the "py" launcher (installed by
REM the standard python.org Windows installer), fall back to "python"
REM on PATH. No virtual environment is required - this project only
REM uses the Python standard library.
where py >nul 2>nul
if %ERRORLEVEL% EQU 0 (
    set "PYTHON_CMD=py -3"
    goto :run
)

where python >nul 2>nul
if %ERRORLEVEL% EQU 0 (
    set "PYTHON_CMD=python"
    goto :run
)

echo ERROR: Python was not found on your PATH.
echo.
echo Install Python 3 from https://www.python.org/downloads/
echo and make sure to check "Add Python to PATH" during setup.
echo.
pause
exit /b 1

:run
%PYTHON_CMD% "%SCRIPT_DIR%run.py" %*
set "EXIT_CODE=%ERRORLEVEL%"

if %EXIT_CODE% NEQ 0 (
    echo.
    echo The application exited with an error - see the message above.
    pause
)

exit /b %EXIT_CODE%
