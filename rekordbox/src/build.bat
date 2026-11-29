@echo off
rem Builds StemMixer as a proxy VERSION.dll for rekordbox (x64, MSVC).
rem The MSVC environment script comes from VCVARS64 in the ledroom-app root .env, or in
rem rekordbox\.env which wins (default: VS 2022 Community).
set "VCVARS64=C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat"
if exist "%~dp0..\..\.env" for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%~dp0..\..\.env") do if /i "%%a"=="VCVARS64" if not "%%b"=="" set "VCVARS64=%%b"
if exist "%~dp0..\.env" for /f "usebackq eol=# tokens=1,* delims==" %%a in ("%~dp0..\.env") do if /i "%%a"=="VCVARS64" if not "%%b"=="" set "VCVARS64=%%b"
call "%VCVARS64%" >nul || exit /b 1
cd /d "%~dp0"
if not exist ..\build mkdir ..\build
cl /nologo /O2 /MT /std:c++17 /EHsc /W4 /LD stemmixer.cpp /Fo..\build\ /Fe..\build\version.dll /link /DLL /MANIFEST:EMBED user32.lib gdi32.lib || exit /b 1
