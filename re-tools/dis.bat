@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars32.bat" >nul
dumpbin /nologo /disasm:nobytes /range:%1,%2 "%BR_GAME%\rayne1.exe"
