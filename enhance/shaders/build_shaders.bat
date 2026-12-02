@echo off
set FXC="C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x86\fxc.exe"
cd /d %~dp0
for %%f in (ps_*.hlsl) do %FXC% /nologo /T ps_2_0 /E main /O3 /Fo %%~nf.cso %%f || exit /b 1
for %%f in (vs_*.hlsl) do %FXC% /nologo /T vs_2_0 /E main /O3 /Fo %%~nf.cso %%f || exit /b 1
rem ---- world extras (loaded by enhance.asi by name)
%FXC% /nologo /T vs_2_0 /E main /O3 /Fo x_wind_prelit.cso x_wind_prelit.hlsl || exit /b 1
%FXC% /nologo /T vs_2_0 /E main /O3 /Fo x_wind_lit.cso x_wind_lit.hlsl || exit /b 1
%FXC% /nologo /T vs_2_0 /E main /O3 /Fo x_water_prelit.cso x_water_prelit.hlsl || exit /b 1
%FXC% /nologo /T vs_2_0 /E main /O3 /Fo x_water_lit.cso x_water_lit.hlsl || exit /b 1
%FXC% /nologo /T ps_2_b /E main /O3 /Fo ps_D4B5C60F_detail.cso x_detail.hlsl || exit /b 1
for %%h in (1E745F38 D4B5C60F F8CFABE9 DCF4E36B) do (
  %FXC% /nologo /T ps_2_b /E main /O3 /DORIG_%%h /DMODE_SOFT /Fo ps_%%h_soft.cso x_special.hlsl || exit /b 1
  %FXC% /nologo /T ps_2_b /E main /O3 /DORIG_%%h /DMODE_WATER /Fo ps_%%h_water.cso x_special.hlsl || exit /b 1
)
rem ---- prop / static reflections (specular pass variants)
%FXC% /nologo /T vs_2_0 /E main /O3 /Fo x_refl_dir.cso x_refl_vs.hlsl || exit /b 1
%FXC% /nologo /T vs_2_0 /E main /O3 /DPOINT /Fo x_refl_point.cso x_refl_vs.hlsl || exit /b 1
%FXC% /nologo /T ps_2_0 /E main /O3 /Fo ps_FD431F43_refl.cso x_refl_ps.hlsl || exit /b 1
rem ---- engine-side HDR look (bloom + filmic curve)
for %%s in (x_hdr_bright x_hdr_blur) do %FXC% /nologo /T ps_2_0 /E main /O3 /Fo %%s.cso %%s.hlsl || exit /b 1
rem ---- engine-side ambient occlusion (ps_3_0 needs a vs_3_0 partner)
%FXC% /nologo /T vs_3_0 /E main /O3 /Fo x_post_vs.cso x_post_vs.hlsl || exit /b 1
for %%s in (x_ao x_ao_blur x_ao_apply) do %FXC% /nologo /T ps_3_0 /E main /O3 /Fo %%s.cso %%s.hlsl || exit /b 1
rem ---- soft fog / light-shaft sheets
%FXC% /nologo /T vs_2_0 /E main /O3 /Fo x_soft_vs.cso x_soft_vs.hlsl || exit /b 1
%FXC% /nologo /T ps_2_0 /E main /O3 /Fo x_soft_ps.cso x_soft_ps.hlsl || exit /b 1
%FXC% /nologo /T ps_2_b /E main /O3 /Fo x_hdr_final.cso x_hdr_final.hlsl || exit /b 1
%FXC% /nologo /T ps_3_0 /E main /O3 /Fo x_mblur.cso x_mblur.hlsl || exit /b 1
%FXC% /nologo /T ps_3_0 /E main /O3 /Fo x_fxaa.cso x_fxaa.hlsl || exit /b 1
echo shaders OK
