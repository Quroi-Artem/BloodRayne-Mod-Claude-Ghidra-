@echo off
rem Builds enhance.asi (32-bit). Needs Visual Studio 2022 (Build Tools) with the C++ x86 tools.
set VCVARS=C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars32.bat
if not exist "%VCVARS%" set VCVARS=C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars32.bat
call "%VCVARS%" >nul
cd /d %~dp0
set MH=..\deps\minhook
cl /nologo /LD /O2 /EHsc /MT /I%MH%\include enhance.cpp %MH%\src\buffer.c %MH%\src\hook.c %MH%\src\trampoline.c %MH%\src\hde\hde32.c user32.lib psapi.lib /Fe:enhance.asi /link /DLL

