// BloodRayne (Terminal Cut) rendering enhancements.   plugins\enhance.asi (Ultimate ASI Loader)
//  * forced anisotropic filtering (+ trilinear mips) for every texture the game samples with linear filtering
//  * shader hook: logs/dumps every vertex/pixel shader the game creates (TC translates the 2002 DX8 shaders to D3D9)
//    and can replace pixel shaders with improved Shader Model 3 versions from plugins\shaders\<hash>.cso
// Path: game d3d8.dll (D3D8->D3D9 wrapper) -> d3d9.dll (ReShade) -> system. We hook Direct3DCreate9 of the d3d9.dll the
// wrapper uses, then IDirect3D9::CreateDevice, then the device's SetSamplerState / CreatePixelShader / CreateVertexShader.
// Settings: plugins\enhance.ini   Log: plugins\enhance.log
#include <windows.h>
#include <d3d9.h>
#include <psapi.h>
#include <cstdio>
#include <share.h>
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>
#include <exception>
#include "MinHook.h"

static char g_dir[MAX_PATH];
static FILE* g_log;
static struct { int aniso = 16; int trilinear = 1; int dumpShaders = 1; int replaceShaders = 1; int shadowScale = 4; int waterScale = 2; int compress = 1; int forceShadows = 1; } cfg;
// animation transition smoothing (see smoothPose)
static struct { int on = 1; float blend = 0.12f, threshold = 18.0f; } anim;
// enemy / NPC breathing and idle head movement (see npcLife)
static struct { int on = 1; float breath = 1.0f, look = 7.0f; } npc;
static void logf(const char* fmt, ...) { if (!g_log) return; va_list a; va_start(a, fmt); vfprintf(g_log, fmt, a); va_end(a); fflush(g_log); }

static void loadCfg()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	if (GetFileAttributesA(ini) == INVALID_FILE_ATTRIBUTES) {
		FILE* f = nullptr; fopen_s(&f, ini, "w");
		if (f) { fputs("[enhance]\n; anisotropic filtering level (0 = off, 2/4/8/16)\nanisotropy=16\n; smooth blending between mip levels\ntrilinear=1\n"
			"; write every shader the game creates to plugins\\shaders\\dump (for development)\ndumpShaders=1\n"
			"; use improved shaders from plugins\\shaders\\<hash>.cso\nreplaceShaders=1\n", f); fclose(f); }
	}
	cfg.aniso = GetPrivateProfileIntA("enhance", "anisotropy", 16, ini);
	cfg.trilinear = GetPrivateProfileIntA("enhance", "trilinear", 1, ini);
	cfg.dumpShaders = GetPrivateProfileIntA("enhance", "dumpShaders", 1, ini);
	cfg.replaceShaders = GetPrivateProfileIntA("enhance", "replaceShaders", 1, ini);
	cfg.shadowScale = GetPrivateProfileIntA("enhance", "shadowScale", 4, ini); // 1 = original 256px shadows, 4 = 1024px
	char t[8]; if (!GetPrivateProfileStringA("enhance", "waterScale", "", t, sizeof t, ini)) WritePrivateProfileStringA("enhance", "waterScale", "2", ini);
	cfg.waterScale = GetPrivateProfileIntA("enhance", "waterScale", 2, ini);
	if (!GetPrivateProfileStringA("memory", "compressTextures", "", t, sizeof t, ini)) WritePrivateProfileStringA("memory", "compressTextures", "1", ini);
	cfg.compress = GetPrivateProfileIntA("memory", "compressTextures", 1, ini);
	if (!GetPrivateProfileStringA("enhance", "forceCharacterShadows", "", t, sizeof t, ini)) WritePrivateProfileStringA("enhance", "forceCharacterShadows", "1", ini);
	cfg.forceShadows = GetPrivateProfileIntA("enhance", "forceCharacterShadows", 1, ini);
	if (!GetPrivateProfileStringA("animation", "smoothTransitions", "", t, sizeof t, ini)) {
		WritePrivateProfileStringA("animation", "smoothTransitions", "1", ini); WritePrivateProfileStringA("animation", "blendTime", "0.12", ini); WritePrivateProfileStringA("animation", "jumpDegrees", "18", ini);
	}
	if (!GetPrivateProfileStringA("enemies", "life", "", t, sizeof t, ini)) {
		WritePrivateProfileStringA("enemies", "life", "1", ini); WritePrivateProfileStringA("enemies", "breathing", "1.0", ini); WritePrivateProfileStringA("enemies", "lookDegrees", "7", ini);
	}
	{ char b[32]; npc.on = GetPrivateProfileIntA("enemies", "life", 1, ini);
	  GetPrivateProfileStringA("enemies", "breathing", "1.0", b, sizeof b, ini); npc.breath = (float)atof(b);
	  GetPrivateProfileStringA("enemies", "lookDegrees", "7", b, sizeof b, ini); npc.look = (float)atof(b); }
	{ char b[32]; anim.on = GetPrivateProfileIntA("animation", "smoothTransitions", 1, ini);
	  GetPrivateProfileStringA("animation", "blendTime", "0.12", b, sizeof b, ini); anim.blend = (float)atof(b);
	  GetPrivateProfileStringA("animation", "jumpDegrees", "18", b, sizeof b, ini); anim.threshold = (float)atof(b); }   // DXT5 in memory: 4x less (the game is 32-bit)  // water reflection texture 1024 * this (1 = original)
}

// FNV-1a over the bytecode (shader identity)
static uint32_t hashCode(const DWORD* fn)
{
	uint32_t h = 2166136261u; const DWORD* p = fn;
	for (int i = 0; i < 65536; i++) { const DWORD d = p[i]; for (int k = 0; k < 4; k++) { h ^= (d >> (k * 8)) & 0xff; h *= 16777619u; } if (d == 0x0000FFFF) break; }
	return h;
}
static size_t codeSize(const DWORD* fn) { size_t n = 0; while (n < 65536 && fn[n] != 0x0000FFFF) n++; return (n + 1) * 4; }

typedef HRESULT(STDMETHODCALLTYPE* SetSamplerState_t)(IDirect3DDevice9*, DWORD, D3DSAMPLERSTATETYPE, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* CreatePS_t)(IDirect3DDevice9*, const DWORD*, IDirect3DPixelShader9**);
typedef HRESULT(STDMETHODCALLTYPE* SetPS_t)(IDirect3DDevice9*, IDirect3DPixelShader9*);
static SetPS_t o_SetPS;
static std::unordered_map<IDirect3DPixelShader9*, IDirect3DPixelShader9*> g_repl; // original -> improved
static bool g_useRepl = true;
typedef HRESULT(STDMETHODCALLTYPE* CreateVS_t)(IDirect3DDevice9*, const DWORD*, IDirect3DVertexShader9**);
typedef HRESULT(STDMETHODCALLTYPE* CreateDevice_t)(IDirect3D9*, UINT, D3DDEVTYPE, HWND, DWORD, D3DPRESENT_PARAMETERS*, IDirect3DDevice9**);
typedef IDirect3D9* (WINAPI* Direct3DCreate9_t)(UINT);
static SetSamplerState_t o_SetSamplerState; static CreatePS_t o_CreatePS; static CreateVS_t o_CreateVS;
static CreateDevice_t o_CreateDevice; static Direct3DCreate9_t o_Direct3DCreate9;
static DWORD g_maxAniso = 16;

static HRESULT STDMETHODCALLTYPE hk_SetSamplerState(IDirect3DDevice9* dev, DWORD s, D3DSAMPLERSTATETYPE t, DWORD v)
{
	if (cfg.aniso > 1) {
		if (t == D3DSAMP_MINFILTER && v == D3DTEXF_LINEAR) {
			o_SetSamplerState(dev, s, D3DSAMP_MAXANISOTROPY, g_maxAniso);
			v = D3DTEXF_ANISOTROPIC;
		}
		else if (t == D3DSAMP_MAXANISOTROPY) v = g_maxAniso;
	}
	if (cfg.trilinear && t == D3DSAMP_MIPFILTER && v == D3DTEXF_POINT) v = D3DTEXF_LINEAR;
	return o_SetSamplerState(dev, s, t, v);
}

static void dump(const char* kind, const DWORD* fn, uint32_t h)
{
	char d[MAX_PATH]; sprintf_s(d, "%sshaders", g_dir); CreateDirectoryA(d, nullptr);
	sprintf_s(d, "%sshaders\\dump", g_dir); CreateDirectoryA(d, nullptr);
	char p[MAX_PATH]; sprintf_s(p, "%s\\%s_%08X.bin", d, kind, h);
	if (GetFileAttributesA(p) != INVALID_FILE_ATTRIBUTES) return;
	FILE* f = nullptr; fopen_s(&f, p, "wb"); if (f) { fwrite(fn, 1, codeSize(fn), f); fclose(f); }
}

// improved shaders live in plugins\shaders: ps_<hash>.cso / vs_<hash>.cso, and ps_<hash>_rim.cso = variant used only
// while a replaced vertex shader (which outputs the view vector in TEXCOORD2) is bound
static bool readFile(const char* p, std::string& out)
{
	FILE* f = nullptr; fopen_s(&f, p, "rb"); if (!f) return false;
	fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
	out.assign(n, '\0'); fread(&out[0], 1, n, f); fclose(f); return n > 0;
}
static std::unordered_map<IDirect3DPixelShader9*, IDirect3DPixelShader9*> g_rim;   // original -> rim variant
static std::unordered_map<IDirect3DVertexShader9*, IDirect3DVertexShader9*> g_vrepl; // original -> improved VS
typedef HRESULT(STDMETHODCALLTYPE* SetVS_t)(IDirect3DDevice9*, IDirect3DVertexShader9*);
static SetVS_t o_SetVS;
static std::unordered_map<IDirect3DVertexShader9*, uint32_t> g_vsHash;
static std::unordered_map<IDirect3DPixelShader9*, uint32_t> g_psHash;
static IDirect3DPixelShader9* g_curPS = nullptr;   // what the GAME thinks is bound (original objects)
static IDirect3DVertexShader9* g_curVS = nullptr;

static HRESULT STDMETHODCALLTYPE hk_CreatePS(IDirect3DDevice9* dev, const DWORD* fn, IDirect3DPixelShader9** out)
{
	const uint32_t h = fn ? hashCode(fn) : 0;
	if (fn && cfg.dumpShaders) dump("ps", fn, h);
	const HRESULT ho = o_CreatePS(dev, fn, out);   // the game always gets its original shader object
	if (SUCCEEDED(ho) && out && *out) g_psHash[*out] = h;
	if (fn && cfg.replaceShaders && SUCCEEDED(ho) && out && *out) {
		char p[MAX_PATH]; std::string buf; IDirect3DPixelShader9* rep = nullptr;
		sprintf_s(p, "%sshaders\\ps_%08X.cso", g_dir, h);
		if (readFile(p, buf)) { const bool ok = SUCCEEDED(o_CreatePS(dev, (const DWORD*)buf.data(), &rep)); if (ok) g_repl[*out] = rep; logf("pixel shader %08X -> improved %s\n", h, ok ? "loaded" : "FAILED"); }
		sprintf_s(p, "%sshaders\\ps_%08X_rim.cso", g_dir, h); rep = nullptr;
		if (readFile(p, buf)) { const bool ok = SUCCEEDED(o_CreatePS(dev, (const DWORD*)buf.data(), &rep)); if (ok) g_rim[*out] = rep; logf("pixel shader %08X -> rim variant %s\n", h, ok ? "loaded" : "FAILED"); }
	}
	if (!g_repl.count(out ? *out : nullptr)) logf("pixel shader %08X created (%u bytes)\n", h, fn ? (unsigned)codeSize(fn) : 0);
	return ho;
}

static HRESULT STDMETHODCALLTYPE hk_CreateVS(IDirect3DDevice9* dev, const DWORD* fn, IDirect3DVertexShader9** out)
{
	const uint32_t h = fn ? hashCode(fn) : 0;
	if (fn && cfg.dumpShaders) dump("vs", fn, h);
	const HRESULT ho = o_CreateVS(dev, fn, out);
	if (SUCCEEDED(ho) && out && *out) g_vsHash[*out] = h;
	if (fn && cfg.replaceShaders && SUCCEEDED(ho) && out && *out) {
		char p[MAX_PATH]; std::string buf; IDirect3DVertexShader9* rep = nullptr;
		sprintf_s(p, "%sshaders\\vs_%08X.cso", g_dir, h);
		if (readFile(p, buf)) { const bool ok = SUCCEEDED(o_CreateVS(dev, (const DWORD*)buf.data(), &rep)); if (ok) g_vrepl[*out] = rep; logf("vertex shader %08X -> improved %s\n", h, ok ? "loaded" : "FAILED"); return ho; }
	}
	logf("vertex shader %08X created (%u bytes)\n", h, fn ? (unsigned)codeSize(fn) : 0);
	return ho;
}

// pick the pixel shader for the current pair: rim variant only with a replaced vertex shader
static IDirect3DPixelShader9* choosePS()
{
	IDirect3DPixelShader9* ps = g_curPS;
	if (!g_useRepl || !ps) return ps;
	if (g_curVS && g_vrepl.count(g_curVS)) { auto r = g_rim.find(ps); if (r != g_rim.end()) return r->second; }
	auto it = g_repl.find(ps); return it != g_repl.end() ? it->second : ps;
}

static HRESULT STDMETHODCALLTYPE hk_SetPS(IDirect3DDevice9* dev, IDirect3DPixelShader9* ps)
{
	static bool prev = false; const bool k = (GetAsyncKeyState(VK_F9) & 0x8000) != 0;
	if (k && !prev) { g_useRepl = !g_useRepl; logf("F9: improved shaders %s\n", g_useRepl ? "ON" : "off"); }
	prev = k;
	g_curPS = ps;
	return o_SetPS(dev, choosePS());
}

static HRESULT STDMETHODCALLTYPE hk_SetVS(IDirect3DDevice9* dev, IDirect3DVertexShader9* vs)
{
	g_curVS = vs;
	IDirect3DVertexShader9* use = vs;
	if (g_useRepl && vs) { auto it = g_vrepl.find(vs); if (it != g_vrepl.end()) use = it->second; }
	const HRESULT hr = o_SetVS(dev, use);
	if (g_curPS) o_SetPS(dev, choosePS());   // the pairing may have changed
	return hr;
}

// ---- render-texture diagnostics (character shadows are drawn into small render textures and projected)
typedef HRESULT(STDMETHODCALLTYPE* CreateTexture_t)(IDirect3DDevice9*, UINT, UINT, UINT, DWORD, D3DFORMAT, D3DPOOL, IDirect3DTexture9**, HANDLE*);
typedef HRESULT(STDMETHODCALLTYPE* SetViewport_t)(IDirect3DDevice9*, const D3DVIEWPORT9*);
typedef HRESULT(STDMETHODCALLTYPE* SetRenderTarget_t)(IDirect3DDevice9*, DWORD, IDirect3DSurface9*);
static CreateTexture_t o_CreateTexture; static SetViewport_t o_SetViewport; static SetRenderTarget_t o_SetRenderTarget;
static int g_rtLogged = 0, g_vpLogged = 0;
static UINT g_rtW = 0, g_rtH = 0; // size of the current render target

// Shadow upscaling: the engine renders each character's shadow into a 256x256 render texture and projects it onto the
// world. Those textures are created at 256*shadowScale instead, and viewports set while one is bound are scaled to match.
// The shader samples in 0..1 texture coordinates, so the projection is unchanged - only sharper.
typedef HRESULT(STDMETHODCALLTYPE* CreateDS_t)(IDirect3DDevice9*, UINT, UINT, D3DFORMAT, D3DMULTISAMPLE_TYPE, DWORD, BOOL, IDirect3DSurface9**, HANDLE*);
static CreateDS_t o_CreateDS;
static std::unordered_map<IDirect3DBaseTexture9*, int> g_texClass; static std::unordered_map<IDirect3DTexture9*, int> g_lmBlock;   // 0 none, 1 grass (rooted at v=1), 2 hanging (v=0)
static IDirect3DTexture9* g_waterRT = nullptr;
static std::unordered_map<IDirect3DTexture9*, int> g_bigRT; // upscaled shadow textures
static std::unordered_map<IDirect3DTexture9*, int> g_lightMapRT;   // all 256x256 render textures (dynamic light maps)
static UINT g_shadowSrc = 256; static int g_shadowScale = 4;
static bool g_rtScaled = false; // current render target is an upscaled shadow texture
static UINT g_rtK = 1, g_rtSrc = 256;  // viewport scale for the current render target (upscaled shadow or water texture)
static int g_waterK = 2;              // water reflection texture: 1024 * this

// ---- texture compression (memory). The game is 32-bit (4 GB with large-address-aware) and its loader expands every
// texture to 32-bit A8R8G8B8 in the managed pool (= a system-memory copy): with the HD textures a level reaches ~3.8 GB
// and bigger levels run out. Managed A8R8G8B8 textures are created as DXT5 (4x smaller) instead; the game still locks
// them as 32-bit: it gets a temporary 32-bit buffer per level, which is compressed (D3DX) into the real level on unlock.
typedef HRESULT(WINAPI* D3DXLoadSurfaceFromMemory_t)(IDirect3DSurface9*, const PALETTEENTRY*, const RECT*, LPCVOID, D3DFORMAT, UINT, const PALETTEENTRY*, const RECT*, DWORD, D3DCOLOR);
static D3DXLoadSurfaceFromMemory_t p_D3DXLoadSurfaceFromMemory = nullptr;
typedef HRESULT(STDMETHODCALLTYPE* TexLock_t)(IDirect3DTexture9*, UINT, D3DLOCKED_RECT*, const RECT*, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* TexUnlock_t)(IDirect3DTexture9*, UINT);
typedef HRESULT(STDMETHODCALLTYPE* TexDesc_t)(IDirect3DTexture9*, UINT, D3DSURFACE_DESC*);
static TexLock_t o_TexLock; static TexUnlock_t o_TexUnlock; static TexDesc_t o_TexDesc;
struct Packed { UINT w, h, levels; std::vector<std::vector<BYTE>> buf; std::vector<DWORD> flags; };
static std::unordered_map<IDirect3DTexture9*, Packed> g_packed;
static void logMemory(const char* why);
static int g_inEncode = 0;   // our own real lock of a packed texture: the surface hooks stay out of the way
static int g_compressOn = -1; static bool g_texHooked = false;   // compressOn: set from cfg at first use
static unsigned g_packedN = 0; static double g_packedSavedMB = 0, g_packedSec = 0;
static int classifyAlpha(const BYTE* px, UINT w, UINT h, UINT pitch);   // plant classifier on 32-bit pixels
// DXT5 (BC3) block encoder, no D3DX: colour endpoints = bounding box along the main diagonal with a small inset,
// indices by projection; alpha = min/max with 8 interpolated steps. px = BGRA rows.
static inline WORD to565(int r, int g, int b) { return (WORD)(((r * 31 + 127) / 255) << 11 | ((g * 63 + 127) / 255) << 5 | ((b * 31 + 127) / 255)); }
static void encodeBlockDXT5(const BYTE blk[16][4], BYTE* out)
{
	// alpha
	int amin = 255, amax = 0; for (int i = 0; i < 16; i++) { amin = min(amin, (int)blk[i][3]); amax = max(amax, (int)blk[i][3]); }
	out[0] = (BYTE)amax; out[1] = (BYTE)amin;
	unsigned long long abits = 0;
	if (amax > amin) {
		for (int i = 0; i < 16; i++) {
			// palette for a0 > a1: a0, a1, (6a0+a1)/7 ... ; index by nearest step
			const int t = ((blk[i][3] - amin) * 7 + (amax - amin) / 2) / (amax - amin);   // 0 = amin .. 7 = amax
			static const int map[8] = { 1, 7, 6, 5, 4, 3, 2, 0 };
			abits |= (unsigned long long)map[t] << (3 * i);
		}
	}
	for (int i = 0; i < 6; i++) out[2 + i] = (BYTE)(abits >> (8 * i));
	// colour (BGRA input)
	int mn[3] = { 255, 255, 255 }, mx[3] = { 0, 0, 0 };
	for (int i = 0; i < 16; i++) for (int c = 0; c < 3; c++) { mn[c] = min(mn[c], (int)blk[i][2 - c]); mx[c] = max(mx[c], (int)blk[i][2 - c]); }   // c: 0 r, 1 g, 2 b
	for (int c = 0; c < 3; c++) { const int in = (mx[c] - mn[c]) >> 4; mn[c] = min(255, mn[c] + in); mx[c] = max(0, mx[c] - in); }
	WORD c0 = to565(mx[0], mx[1], mx[2]), c1 = to565(mn[0], mn[1], mn[2]);
	if (c0 < c1) { const WORD t = c0; c0 = c1; c1 = t; const int* a = mn; (void)a; for (int c = 0; c < 3; c++) { const int t2 = mn[c]; mn[c] = mx[c]; mx[c] = t2; } }
	out[8] = (BYTE)c0; out[9] = (BYTE)(c0 >> 8); out[10] = (BYTE)c1; out[11] = (BYTE)(c1 >> 8);
	DWORD cbits = 0;
	if (c0 != c1) {
		// decoded endpoint colours
		const int e0[3] = { ((c0 >> 11) & 31) * 255 / 31, ((c0 >> 5) & 63) * 255 / 63, (c0 & 31) * 255 / 31 };
		const int e1[3] = { ((c1 >> 11) & 31) * 255 / 31, ((c1 >> 5) & 63) * 255 / 63, (c1 & 31) * 255 / 31 };
		const int d[3] = { e1[0] - e0[0], e1[1] - e0[1], e1[2] - e0[2] }, dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
		for (int i = 0; i < 16; i++) {
			const int p = (blk[i][2] - e0[0]) * d[0] + (blk[i][1] - e0[1]) * d[1] + (blk[i][0] - e0[2]) * d[2];
			int t = dd > 0 ? (p * 3 + dd / 2) / dd : 0; t = max(0, min(3, t));               // 0 = e0 .. 3 = e1
			static const int map[4] = { 0, 2, 3, 1 };
			cbits |= (DWORD)map[t] << (2 * i);
		}
	}
	out[12] = (BYTE)cbits; out[13] = (BYTE)(cbits >> 8); out[14] = (BYTE)(cbits >> 16); out[15] = (BYTE)(cbits >> 24);
}
static void encodeDXT5(const BYTE* px, UINT w, UINT h, BYTE* dst, UINT dstPitch)
{
	BYTE blk[16][4];
	for (UINT by = 0; by < (h + 3) / 4; by++) for (UINT bx = 0; bx < (w + 3) / 4; bx++) {
		for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
			const UINT x = min(w - 1, bx * 4 + i), y = min(h - 1, by * 4 + j);
			memcpy(blk[j * 4 + i], px + ((size_t)y * w + x) * 4, 4);
		}
		encodeBlockDXT5(blk, dst + by * dstPitch + bx * 16);
	}
}
static HRESULT STDMETHODCALLTYPE hk_TexDesc(IDirect3DTexture9* t, UINT lv, D3DSURFACE_DESC* d)
{
	const HRESULT hr = o_TexDesc(t, lv, d);
	if (SUCCEEDED(hr) && d && g_packed.count(t)) d->Format = D3DFMT_A8R8G8B8;   // the game sees the format it asked for
	return hr;
}
static HRESULT STDMETHODCALLTYPE hk_TexLock(IDirect3DTexture9* t, UINT lv, D3DLOCKED_RECT* lr, const RECT* r, DWORD fl)
{
	auto it = g_packed.find(t);
	if (it == g_packed.end()) return o_TexLock(t, lv, lr, r, fl);
	Packed& p = it->second; if (lv >= p.levels || !lr) return D3DERR_INVALIDCALL;
	const UINT w = max(1u, p.w >> lv), h = max(1u, p.h >> lv);
	try { p.buf[lv].resize((size_t)w * h * 4); }
	catch (...) { static int n = 0; if (n < 10) { n++; logMemory("STAGING BUFFER ALLOCATION FAILED"); } return E_OUTOFMEMORY; }
	p.flags[lv] = fl;
	lr->Pitch = w * 4; lr->pBits = p.buf[lv].data() + (r ? (size_t)r->top * w * 4 + (size_t)r->left * 4 : 0);
	if (r || (fl & D3DLOCK_READONLY)) { static int n = 0; if (n < 5) { n++; logf("texture compression: partial/read lock on a packed texture (%ux%u level %u)\n", p.w, p.h, lv); } }
	return D3D_OK;
}
static HRESULT STDMETHODCALLTYPE hk_TexUnlock(IDirect3DTexture9* t, UINT lv)
{
	auto it = g_packed.find(t);
	if (it == g_packed.end()) return o_TexUnlock(t, lv);
	Packed& p = it->second; if (lv >= p.levels) return D3DERR_INVALIDCALL;
	std::vector<BYTE>& b = p.buf[lv]; if (b.empty()) return D3D_OK;
	const UINT w = max(1u, p.w >> lv), h = max(1u, p.h >> lv);
	if (!(p.flags[lv] & D3DLOCK_READONLY)) {
		LARGE_INTEGER a, c; QueryPerformanceCounter(&a);
		D3DLOCKED_RECT lr;   // the real (DXT5) level: locked directly, no extra references taken
		g_inEncode++;
		if (SUCCEEDED(o_TexLock(t, lv, &lr, nullptr, 0))) { encodeDXT5(b.data(), w, h, (BYTE*)lr.pBits, (UINT)lr.Pitch); o_TexUnlock(t, lv); }
		g_inEncode--;
		if (lv == 0) g_texClass[t] = classifyAlpha(b.data(), w, h, w * 4);
		LARGE_INTEGER fq; QueryPerformanceFrequency(&fq); QueryPerformanceCounter(&c); g_packedSec += double(c.QuadPart - a.QuadPart) / fq.QuadPart;
	}
	std::vector<BYTE>().swap(b);
	{ static int nr = 0; if (nr < 6) { nr++; t->AddRef(); const ULONG rc = t->Release(); logf("texture compression: %ux%u level %u packed, texture references now %u\n", w, h, lv, (unsigned)rc); } }
	return D3D_OK;
}
// The game fills textures by CopyRects from a 32-bit system-memory image into each level's SURFACE (d3d8 wrapper:
// format check via GetDesc, then a lock / copy on the surface). So the levels' surfaces of a packed texture behave the
// same way: they report A8R8G8B8 and their Lock/Unlock go through the texture's 32-bit staging buffer.
typedef HRESULT(STDMETHODCALLTYPE* SurfDesc_t)(IDirect3DSurface9*, D3DSURFACE_DESC*);
typedef HRESULT(STDMETHODCALLTYPE* SurfLock_t)(IDirect3DSurface9*, D3DLOCKED_RECT*, const RECT*, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* SurfUnlock_t)(IDirect3DSurface9*);
static SurfDesc_t o_SurfDesc; static SurfLock_t o_SurfLock; static SurfUnlock_t o_SurfUnlock;
struct PackedSurf { IDirect3DTexture9* tex; UINT level; };
static std::unordered_map<IDirect3DSurface9*, PackedSurf> g_packedSurf;
static bool packedSurface(IDirect3DSurface9* s, PackedSurf& ps)
{
	if (g_inEncode) return false;
	auto it = g_packedSurf.find(s); if (it == g_packedSurf.end() || !g_packed.count(it->second.tex)) return false;
	IDirect3DTexture9* c = nullptr;   // the surface address may have been reused: check it still belongs to that texture
	if (FAILED(s->GetContainer(__uuidof(IDirect3DTexture9), (void**)&c)) || !c) return false;
	const bool ok = c == it->second.tex; c->Release();
	if (ok) ps = it->second; else g_packedSurf.erase(it);
	return ok;
}
static HRESULT STDMETHODCALLTYPE hk_SurfDesc(IDirect3DSurface9* s, D3DSURFACE_DESC* d)
{
	const HRESULT hr = o_SurfDesc(s, d);
	PackedSurf ps; if (SUCCEEDED(hr) && d && packedSurface(s, ps)) d->Format = D3DFMT_A8R8G8B8;
	return hr;
}
static HRESULT STDMETHODCALLTYPE hk_SurfLock(IDirect3DSurface9* s, D3DLOCKED_RECT* lr, const RECT* r, DWORD fl)
{
	PackedSurf ps; if (!packedSurface(s, ps)) return o_SurfLock(s, lr, r, fl);
	return hk_TexLock(ps.tex, ps.level, lr, r, fl);
}
static HRESULT STDMETHODCALLTYPE hk_SurfUnlock(IDirect3DSurface9* s)
{
	PackedSurf ps; if (!packedSurface(s, ps)) return o_SurfUnlock(s);
	return hk_TexUnlock(ps.tex, ps.level);
}
static bool packTexture(IDirect3DDevice9* dev, UINT w, UINT h, UINT lv, DWORD usage, D3DFORMAT fmt, D3DPOOL pool, IDirect3DTexture9** out, HANDLE* sh)
{
	if (g_compressOn < 0) g_compressOn = cfg.compress;
	if (!g_compressOn || pool != D3DPOOL_MANAGED || usage != 0 || (fmt != D3DFMT_A8R8G8B8 && fmt != D3DFMT_X8R8G8B8) || w < 64 || h < 64 || (w & 3) || (h & 3)) return false;
	{ static bool said = false; if (!said) { said = true; logf("texture compression: on (DXT5, built-in encoder)\n"); } }
	if (FAILED(o_CreateTexture(dev, w, h, lv, usage, D3DFMT_DXT5, pool, out, sh)) || !*out) return false;
	if (!g_texHooked) {
		void** vt = *(void***)*out;
		MH_CreateHook(vt[17], (void*)&hk_TexDesc, (void**)&o_TexDesc); MH_CreateHook(vt[19], (void*)&hk_TexLock, (void**)&o_TexLock);
		MH_CreateHook(vt[20], (void*)&hk_TexUnlock, (void**)&o_TexUnlock);
		if (MH_EnableHook(vt[17]) != MH_OK || MH_EnableHook(vt[19]) != MH_OK || MH_EnableHook(vt[20]) != MH_OK) { logf("texture compression: hooks failed, off\n"); g_compressOn = 0; (*out)->Release(); *out = nullptr; return false; }
		g_texHooked = true;
	}
	Packed p; p.w = w; p.h = h; p.levels = (*out)->GetLevelCount(); p.buf.resize(p.levels); p.flags.resize(p.levels);
	try { g_packed[*out] = std::move(p); } catch (...) { logMemory("PACK TABLE ALLOCATION FAILED"); (*out)->Release(); *out = nullptr; return false; }
	for (UINT l = 0; l < (*out)->GetLevelCount(); l++) {
		IDirect3DSurface9* sf = nullptr;
		if (SUCCEEDED((*out)->GetSurfaceLevel(l, &sf)) && sf) {
			static bool surfHooked = false;
			if (!surfHooked) {
				surfHooked = true; void** sv = *(void***)sf;
				MH_CreateHook(sv[12], (void*)&hk_SurfDesc, (void**)&o_SurfDesc); MH_CreateHook(sv[13], (void*)&hk_SurfLock, (void**)&o_SurfLock); MH_CreateHook(sv[14], (void*)&hk_SurfUnlock, (void**)&o_SurfUnlock);
				const bool ok = MH_EnableHook(sv[12]) == MH_OK && MH_EnableHook(sv[13]) == MH_OK && MH_EnableHook(sv[14]) == MH_OK;
				logf("texture compression: surface hooks %s\n", ok ? "installed" : "FAILED");
			}
			g_packedSurf[sf] = { *out, l }; sf->Release();
		}
	}
	g_packedN++; g_packedSavedMB += w * h * 3.0 * 4 / 3 / 1048576.0;
	if ((g_packedN & 63) == 0) { logf("texture compression: %u textures packed, ~%.0f MB saved, %.1f s spent compressing\n", g_packedN, g_packedSavedMB, g_packedSec); logMemory("loading"); }
	return true;
}

static HRESULT STDMETHODCALLTYPE hk_CreateTexture(IDirect3DDevice9* dev, UINT w, UINT h, UINT lv, DWORD usage, D3DFORMAT fmt, D3DPOOL pool, IDirect3DTexture9** out, HANDLE* sh)
{
	if (out && packTexture(dev, w, h, lv, usage, fmt, pool, out, sh)) { g_bigRT.erase(*out); g_texClass.erase(*out); g_lmBlock.erase(*out); return D3D_OK; }
	if (g_waterK > 1 && (usage & D3DUSAGE_RENDERTARGET) && w == 1024 && h == 1024) {
		const HRESULT hr = o_CreateTexture(dev, w * g_waterK, h * g_waterK, lv, usage, fmt, pool, out, sh);
		if (SUCCEEDED(hr) && out && *out) { g_bigRT.erase(*out); g_texClass.erase(*out); g_packed.erase(*out); g_waterRT = *out; logf("water reflection texture registered (%ux%u)\n", w * g_waterK, h * g_waterK); return hr; }
		logf("sharper water reflection texture failed (%08X), using original size\n", (unsigned)hr);
	}
	const bool scale = g_shadowScale > 1 && (usage & D3DUSAGE_RENDERTARGET) && w == g_shadowSrc && h == g_shadowSrc;
	if ((usage & D3DUSAGE_RENDERTARGET) && g_rtLogged < 40) { g_rtLogged++; logf("render texture created: %ux%u levels %u format %d usage %08X%s\n", w, h, lv, (int)fmt, usage, scale ? " -> upscaled" : ""); }
	if (scale) {
		const HRESULT hr = o_CreateTexture(dev, w * g_shadowScale, h * g_shadowScale, lv, usage, fmt, pool, out, sh);
		if (SUCCEEDED(hr) && out && *out) { g_bigRT[*out] = 1; g_lightMapRT[*out] = 1; g_texClass.erase(*out); g_packed.erase(*out); return hr; }
		logf("upscaled shadow texture failed (%08X), using original size\n", (unsigned)hr);
	}
	const HRESULT hr = o_CreateTexture(dev, w, h, lv, usage, fmt, pool, out, sh);
	if (FAILED(hr)) { static int nf = 0; if (nf < 60) { nf++; logf("TEXTURE FAILED %ux%u levels %u format %d pool %d usage %08X -> %08X%s\n", w, h, lv, (int)fmt, (int)pool, usage, (unsigned)hr, hr == E_OUTOFMEMORY || hr == D3DERR_OUTOFVIDEOMEMORY ? " (out of memory)" : ""); } }
	if (SUCCEEDED(hr) && out && *out) {
		g_bigRT.erase(*out); g_texClass.erase(*out); g_lmBlock.erase(*out); g_packed.erase(*out);
		if ((usage & D3DUSAGE_RENDERTARGET) && w == g_shadowSrc && h == g_shadowSrc) g_lightMapRT[*out] = 1; else g_lightMapRT.erase(*out);
		if (*out == g_waterRT) g_waterRT = nullptr;
		// the water reflection is rendered into the one 1024x1024 render texture
		if ((usage & D3DUSAGE_RENDERTARGET) && w == 1024 && h == 1024) { g_waterRT = *out; logf("water reflection texture registered\n"); }
	}
	return hr;
}
static HRESULT STDMETHODCALLTYPE hk_CreateDS(IDirect3DDevice9* dev, UINT w, UINT h, D3DFORMAT f, D3DMULTISAMPLE_TYPE ms, DWORD q, BOOL disc, IDirect3DSurface9** out, HANDLE* sh)
{
	if (g_shadowScale > 1 && w == g_shadowSrc && h == g_shadowSrc) {
		logf("depth surface %ux%u -> upscaled\n", w, h);
		const HRESULT hr = o_CreateDS(dev, w * g_shadowScale, h * g_shadowScale, f, ms, q, disc, out, sh);
		if (SUCCEEDED(hr)) return hr;
	}
	return o_CreateDS(dev, w, h, f, ms, q, disc, out, sh);
}
static HRESULT STDMETHODCALLTYPE hk_SetRenderTarget(IDirect3DDevice9* dev, DWORD i, IDirect3DSurface9* s)
{
	if (i == 0 && s) {
		D3DSURFACE_DESC d; if (SUCCEEDED(s->GetDesc(&d))) { if ((d.Width != g_rtW || d.Height != g_rtH) && g_vpLogged < 40) { g_vpLogged++; logf("render target -> %ux%u\n", d.Width, d.Height); } g_rtW = d.Width; g_rtH = d.Height; }
		g_rtScaled = false; g_rtK = 1;
		if (!g_bigRT.empty() || g_waterRT) {
			IDirect3DTexture9* t = nullptr;
			if (SUCCEEDED(s->GetContainer(__uuidof(IDirect3DTexture9), (void**)&t)) && t) {
				g_rtScaled = g_bigRT.count(t) != 0;
				if (g_rtScaled) { g_rtK = (UINT)g_shadowScale; g_rtSrc = g_shadowSrc; }
				else if (t == g_waterRT && g_waterK > 1) { g_rtK = (UINT)g_waterK; g_rtSrc = 1024; }
				t->Release();
			}
		}
	}
	return o_SetRenderTarget(dev, i, s);
}
static HRESULT STDMETHODCALLTYPE hk_SetViewport(IDirect3DDevice9* dev, const D3DVIEWPORT9* vp)
{
	if (vp && g_rtK > 1 && vp->X + vp->Width <= g_rtSrc && vp->Y + vp->Height <= g_rtSrc) {
		D3DVIEWPORT9 v = *vp; const DWORD k = g_rtK;
		v.X *= k; v.Y *= k; v.Width *= k; v.Height *= k;
		return o_SetViewport(dev, &v);
	}
	return o_SetViewport(dev, vp);
}

// =====================================================================================================================
// World effects, chosen per draw call from (original vertex shader, original pixel shader, bound textures):
//  * wind      prelit/lit prop shaders + an alpha-cut plant texture -> swaying vertex shader (x_wind_*.cso)
//  * water     a draw that samples the water reflection render texture -> rippled reflection (x_water_*, *_water)
//  * shadows   a draw that samples an upscaled shadow texture -> soft PCF edges (ps_<hash>_soft.cso)
//  * detail    lightmapped world (vs 7B662945 + ps D4B5C60F) -> micro relief (ps_D4B5C60F_detail.cso)
// Plus: the camera (rebuilt from the engine's vertex shader constants), Rayne's view mode (blood rage / aura) and the
// cutscene letterbox flag are written into 17 pixels of the top-left back buffer row every frame; ReShade's
// BR_Remaster.fx reads them (BR_GameState) and restores the pixels.
static IDirect3DBaseTexture9* g_stageTex[4] = {};
static float g_vsc[101][4];                                            // shadow copy of the vertex shader constants
static UINT g_bbW = 0, g_bbH = 0;
static double g_t0 = 0, g_freq = 0;
static float g_time = 0;
static struct { int wind = 1; float windAmp = 0.35f; int water = 1; float ripple = 1.0f; int softShadows = 1; float softness = 6.0f; int detail = 1; float detailStrength = 1.0f; int gameState = 1; int reflect = 1; float reflStrength = 1.0f; int smoothLightmaps = 1; float shadowStrength = 4.0f; int softFog = 1; float softDist = 1.5f, softNear = 2.0f; } fx;
static bool g_snapShadow = false; static void saveSurfaceBMP(IDirect3DDevice9* dev, IDirect3DSurface9* src, const char* name, int sc);
static UINT g_drawPrims = 0;                                          // primitive count of the current draw
static bool softFogBind(IDirect3DDevice9* dev); static void softFogUnbind(IDirect3DDevice9* dev);

static float iniFloat(const char* ini, const char* key, float def)
{
	char d[32], b[64]; sprintf_s(d, "%g", def); GetPrivateProfileStringA("world", key, d, b, sizeof b, ini); return (float)atof(b);
}
static void loadFxCfg()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	char t[8]; if (!GetPrivateProfileStringA("world", "wind", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[world]\n; plants sway in the wind (1/0) and how far the tips move (game units, ~feet)\nwind=1\nwindAmplitude=0.35\n"
			"; rippled water reflections and ripple strength\nwater=1\nwaterRipple=1.0\n"
			"; soft edges on character shadows and blur radius (texels of the 1024 shadow texture)\nsoftShadows=1\nshadowSoftness=6\n"
			"; relief detail on walls, wood, stone and bark, and its strength\ndetail=1\ndetailStrength=1.0\n"
			"; send camera / blood rage / cutscene state to ReShade (BR_Remaster.fx)\ngameState=1\n", f); fclose(f); }
	}
	fx.wind = GetPrivateProfileIntA("world", "wind", 1, ini); fx.windAmp = iniFloat(ini, "windAmplitude", 0.35f);
	fx.water = GetPrivateProfileIntA("world", "water", 1, ini); fx.ripple = iniFloat(ini, "waterRipple", 1.0f);
	if (!GetPrivateProfileStringA("world", "shadowStrength", "", t, sizeof t, ini)) WritePrivateProfileStringA("world", "shadowStrength", "4", ini);
	fx.shadowStrength = iniFloat(ini, "shadowStrength", 4.0f);
	fx.softShadows = GetPrivateProfileIntA("world", "softShadows", 1, ini); fx.softness = iniFloat(ini, "shadowSoftness", 6.0f);
	fx.detail = GetPrivateProfileIntA("world", "detail", 1, ini); fx.detailStrength = iniFloat(ini, "detailStrength", 1.0f);
	fx.gameState = GetPrivateProfileIntA("world", "gameState", 1, ini);
	if (!GetPrivateProfileStringA("world", "reflections", "", t, sizeof t, ini)) {
		WritePrivateProfileStringA("world", "reflections", "1", ini); WritePrivateProfileStringA("world", "reflectionStrength", "1.0", ini);
	}
	if (!GetPrivateProfileStringA("world", "softFog", "", t, sizeof t, ini)) {
		WritePrivateProfileStringA("world", "softFog", "1", ini); WritePrivateProfileStringA("world", "softFogDistance", "1.5", ini); WritePrivateProfileStringA("world", "softFogNear", "2", ini);
	}
	if (!GetPrivateProfileStringA("world", "smoothLightmaps", "", t, sizeof t, ini)) WritePrivateProfileStringA("world", "smoothLightmaps", "1", ini);
	fx.smoothLightmaps = GetPrivateProfileIntA("world", "smoothLightmaps", 1, ini);
	fx.softFog = GetPrivateProfileIntA("world", "softFog", 1, ini); fx.softDist = max(0.1f, iniFloat(ini, "softFogDistance", 1.5f)); fx.softNear = max(0.1f, iniFloat(ini, "softFogNear", 2.0f));
	fx.reflect = GetPrivateProfileIntA("world", "reflections", 1, ini); fx.reflStrength = iniFloat(ini, "reflectionStrength", 1.0f);
}

typedef HRESULT(STDMETHODCALLTYPE* SetTexture_t)(IDirect3DDevice9*, DWORD, IDirect3DBaseTexture9*);
typedef HRESULT(STDMETHODCALLTYPE* SetVSConstF_t)(IDirect3DDevice9*, UINT, const float*, UINT);
typedef HRESULT(STDMETHODCALLTYPE* DrawPrim_t)(IDirect3DDevice9*, D3DPRIMITIVETYPE, UINT, UINT);
typedef HRESULT(STDMETHODCALLTYPE* DrawIdxPrim_t)(IDirect3DDevice9*, D3DPRIMITIVETYPE, INT, UINT, UINT, UINT, UINT);
typedef HRESULT(STDMETHODCALLTYPE* Present_t)(IDirect3DDevice9*, const RECT*, const RECT*, HWND, const RGNDATA*);
static SetTexture_t o_SetTexture; static SetVSConstF_t o_SetVSConstF; static DrawPrim_t o_DrawPrim; static DrawIdxPrim_t o_DrawIdxPrim; static Present_t o_Present;

static HRESULT STDMETHODCALLTYPE hk_SetTexture(IDirect3DDevice9* dev, DWORD s, IDirect3DBaseTexture9* t)
{
	if (s < 4) g_stageTex[s] = t;
	return o_SetTexture(dev, s, t);
}
static HRESULT STDMETHODCALLTYPE hk_SetVSConstF(IDirect3DDevice9* dev, UINT r, const float* d, UINT n)
{
	if (d) for (UINT i = 0; i < n && r + i < 101; i++) memcpy(g_vsc[r + i], d + i * 4, 16);
	return o_SetVSConstF(dev, r, d, n);
}

// extra shaders by file name (cached; nullptr if missing or failed)
static std::unordered_map<std::string, void*> g_extra;
static IDirect3DPixelShader9* extraPS(IDirect3DDevice9* dev, const char* name)
{
	auto it = g_extra.find(name); if (it != g_extra.end()) return (IDirect3DPixelShader9*)it->second;
	char p[MAX_PATH]; std::string buf; IDirect3DPixelShader9* s = nullptr;
	sprintf_s(p, "%sshaders\\%s.cso", g_dir, name);
	if (readFile(p, buf) && FAILED(o_CreatePS(dev, (const DWORD*)buf.data(), &s))) s = nullptr;
	logf("extra pixel shader %s: %s\n", name, s ? "loaded" : "not available");
	g_extra[name] = s; return s;
}
static IDirect3DVertexShader9* extraVS(IDirect3DDevice9* dev, const char* name)
{
	auto it = g_extra.find(name); if (it != g_extra.end()) return (IDirect3DVertexShader9*)it->second;
	char p[MAX_PATH]; std::string buf; IDirect3DVertexShader9* s = nullptr;
	sprintf_s(p, "%sshaders\\%s.cso", g_dir, name);
	if (readFile(p, buf) && FAILED(o_CreateVS(dev, (const DWORD*)buf.data(), &s))) s = nullptr;
	logf("extra vertex shader %s: %s\n", name, s ? "loaded" : "not available");
	g_extra[name] = s; return s;
}

// plant texture classifier: alpha-cut texture whose opaque pixels are concentrated at one end
static int classifyAlpha(const BYTE* px, UINT w, UINT h, UINT pitch)
{
	if (w < 16 || h < 16) return 0;
	const int N = 64; int band[4] = {}, bandN[4] = {}, tot = 0;
	for (int sy = 0; sy < N; sy++) for (int sx = 0; sx < N; sx++) {
		const UINT x = sx * w / N, y = sy * h / N; const bool op = px[y * pitch + x * 4 + 3] >= 128;
		const int b = sy * 4 / N; band[b] += op; bandN[b]++; tot += op;
	}
	const float cov = tot / float(N * N), top = band[0] / float(bandN[0]), bot = band[3] / float(bandN[3]);
	int cls = 0;
	if (cov > 0.04f && cov < 0.85f) { if (bot > top * 1.6f + 0.04f) cls = 1; else if (top > bot * 1.6f + 0.04f) cls = 2; }
	return cls;
}
static int classifyTexture(IDirect3DBaseTexture9* bt)
{
	if (!bt) return 0;
	auto it = g_texClass.find(bt); if (it != g_texClass.end()) return it->second;
	if (g_packed.count((IDirect3DTexture9*)bt)) return 0;   // packed: classified when the game filled it
	int cls = 0;
	if (bt->GetType() == D3DRTYPE_TEXTURE) {
		IDirect3DTexture9* t = (IDirect3DTexture9*)bt; D3DSURFACE_DESC d;
		if (SUCCEEDED(t->GetLevelDesc(0, &d)) && d.Pool != D3DPOOL_DEFAULT && d.Width >= 16 && d.Height >= 16 &&
			(d.Format == D3DFMT_A8R8G8B8 || d.Format == D3DFMT_A4R4G4B4 || d.Format == D3DFMT_A1R5G5B5)) {
			D3DLOCKED_RECT lr;
			if (SUCCEEDED(t->LockRect(0, &lr, nullptr, D3DLOCK_READONLY))) {
				const int N = 64; int band[4] = {}, bandN[4] = {}, tot = 0;
				for (int sy = 0; sy < N; sy++) for (int sx = 0; sx < N; sx++) {
					const UINT x = sx * d.Width / N, y = sy * d.Height / N; const BYTE* row = (const BYTE*)lr.pBits + y * lr.Pitch;
					bool op;
					if (d.Format == D3DFMT_A8R8G8B8) op = row[x * 4 + 3] >= 128;
					else if (d.Format == D3DFMT_A4R4G4B4) op = (((const WORD*)row)[x] >> 12) >= 8;
					else op = (((const WORD*)row)[x] & 0x8000) != 0;
					const int b = sy * 4 / N; band[b] += op; bandN[b]++; tot += op;
				}
				t->UnlockRect(0);
				const float cov = tot / float(N * N), top = band[0] / float(bandN[0]), bot = band[3] / float(bandN[3]);
				if (cov > 0.04f && cov < 0.85f) {
					if (bot > top * 1.6f + 0.04f) cls = 1; else if (top > bot * 1.6f + 0.04f) cls = 2;
				}
				if (cls) logf("plant texture %ux%u fmt %d coverage %.2f top %.2f bottom %.2f -> %s\n", d.Width, d.Height, (int)d.Format, cov, top, bot, cls == 1 ? "grass (rooted at bottom)" : "hanging (rooted at top)");
			}
		}
	}
	g_texClass[bt] = cls; return cls;
}

// Terminal Cut lightmaps were enlarged by pixel repetition: find the block size k (each real texel = k x k identical
// texels) once per texture, so the shader can filter on the real grid
static int lightmapBlock(IDirect3DTexture9* t)
{
	auto it = g_lmBlock.find(t); if (it != g_lmBlock.end()) return it->second;
	if (g_packed.count(t)) return 1;
	int k = 1; D3DSURFACE_DESC d;
	if (SUCCEEDED(t->GetLevelDesc(0, &d)) && d.Pool != D3DPOOL_DEFAULT && (d.Format == D3DFMT_A8R8G8B8 || d.Format == D3DFMT_X8R8G8B8)) {
		D3DLOCKED_RECT lr;
		if (SUCCEEDED(t->LockRect(0, &lr, nullptr, D3DLOCK_READONLY))) {
			auto px = [&](UINT x, UINT y) { return ((const DWORD*)((const BYTE*)lr.pBits + y * lr.Pitch))[x] & 0xFFFFFF; };
			for (int c = 32; c >= 2; c /= 2) {
				if (d.Width % c || d.Height % c || d.Width / c < 4 || d.Height / c < 4) continue;
				int same = 0, n = 0;
				for (UINT y = 1; y < d.Height; y += 37) for (UINT x = 3; x < d.Width; x += 29) { n++; same += px(x, y) == px(x - x % c, y - y % c); }
				if (n && same >= n * 0.97) { k = c; break; }
			}
			t->UnlockRect(0);
		}
		static int logged = 0; if (logged < 12) { logged++; logf("lightmap %ux%u: real texel = %d x %d block\n", d.Width, d.Height, k, k); }
	} else { static int lf = 0; if (lf < 3) { lf++; logf("lightmap format %d: block size not checked\n", (int)d.Format); } }
	g_lmBlock[t] = k; return k;
}
static bool g_bigTex(IDirect3DBaseTexture9* t) { return t && g_bigRT.count((IDirect3DTexture9*)t) != 0; }

// camera rebuilt from c0..c3 (object->clip), c12..c14 (object->world): see BR_Remaster.fx for the consumer
static float g_cam[16]; static bool g_camOK = false; static int g_camFrame = -1, g_frame = 0;
static bool captureCamera()
{
	const float* C0 = g_vsc[0], * C1 = g_vsc[1], * C2 = g_vsc[2], * C3 = g_vsc[3];
	auto len3 = [](const float* v) { return sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); };
	const float l3 = len3(C3); if (l3 < 1e-6f) return false;
	const float fx = len3(C0) / l3, fy = len3(C1) / l3; if (fx < 1e-3f || fy < 1e-3f) return false;
	float X[4], Y[4], Z[4]; for (int i = 0; i < 4; i++) { X[i] = C0[i] / fx; Y[i] = C1[i] / fy; Z[i] = C3[i]; }
	// camera position in object space: solve [X;Y;Z].p = -w
	const float det = X[0] * (Y[1] * Z[2] - Y[2] * Z[1]) - X[1] * (Y[0] * Z[2] - Y[2] * Z[0]) + X[2] * (Y[0] * Z[1] - Y[1] * Z[0]);
	if (fabsf(det) < 1e-9f) return false;
	const float b0 = -X[3], b1 = -Y[3], b2 = -Z[3];
	const float px = (b0 * (Y[1] * Z[2] - Y[2] * Z[1]) - X[1] * (b1 * Z[2] - Y[2] * b2) + X[2] * (b1 * Z[1] - Y[1] * b2)) / det;
	const float py = (X[0] * (b1 * Z[2] - Y[2] * b2) - b0 * (Y[0] * Z[2] - Y[2] * Z[0]) + X[2] * (Y[0] * b2 - b1 * Z[0])) / det;
	const float pz = (X[0] * (Y[1] * b2 - b1 * Z[1]) - X[1] * (Y[0] * b2 - b1 * Z[0]) + b0 * (Y[0] * Z[1] - Y[1] * Z[0])) / det;
	const float* O[3] = { g_vsc[12], g_vsc[13], g_vsc[14] };
	auto toW = [&](float x, float y, float z, float w, float* out) { for (int i = 0; i < 3; i++) out[i] = O[i][0] * x + O[i][1] * y + O[i][2] * z + O[i][3] * w; };
	auto nrm = [](float* v) { const float l = sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); if (l > 1e-9f) { v[0] /= l; v[1] /= l; v[2] /= l; } };
	float pos[3], r[3], u[3], f[3];
	toW(px, py, pz, 1, pos); toW(X[0], X[1], X[2], 0, r); toW(Y[0], Y[1], Y[2], 0, u); toW(Z[0], Z[1], Z[2], 0, f);
	nrm(r); nrm(u); nrm(f);
	// depth: zndc = M33 + M43 / zview, C2 = M33 * C3 + M43 * (0,0,0,1)
	int k = 0; for (int i = 1; i < 3; i++) if (fabsf(C3[i]) > fabsf(C3[k])) k = i;
	const float m33 = C2[k] / C3[k], m43 = C2[3] - m33 * C3[3];
	const float v[16] = { pos[0], pos[1], pos[2], r[0], r[1], r[2], u[0], u[1], u[2], f[0], f[1], f[2], fx, fy, m33, m43 };
	for (int i = 0; i < 16; i++) if (!_finite(v[i])) return false;
	memcpy(g_cam, v, sizeof v); return true;
}

// what effectively is bound for the game's current shaders (after the normal replacements)
static IDirect3DVertexShader9* effVS() { IDirect3DVertexShader9* vs = g_curVS; if (g_useRepl && vs) { auto it = g_vrepl.find(vs); if (it != g_vrepl.end()) vs = it->second; } return vs; }

static bool preDraw(IDirect3DDevice9* dev)
{
	if (!g_useRepl || !g_curVS) return false;
	const auto vi = g_vsHash.find(g_curVS); if (vi == g_vsHash.end()) return false;
	const uint32_t vh = vi->second; uint32_t ph = 0;
	if (g_curPS) { auto pi = g_psHash.find(g_curPS); if (pi != g_psHash.end()) ph = pi->second; }
	const bool mainPass = g_bbW && g_rtW == g_bbW && g_rtH == g_bbH;
	if (mainPass && g_camFrame != g_frame && (vh == 0x7B662945 || vh == 0xFA5AD90B || vh == 0xB1A7DECE || vh == 0x1C17E68A)) {
		if (captureCamera()) { g_camOK = true; g_camFrame = g_frame; }
	}
	IDirect3DBaseTexture9* t0 = g_stageTex[0], * t1 = g_stageTex[1];
	char name[64];
	{	// diagnostics: each shader pair once, with what it samples
		static std::unordered_map<uint64_t, int> seen;
		const uint64_t key = ((uint64_t)vh << 32) | ph;
		if (seen.size() < 400 && !seen.count(key)) {
			seen[key] = 1; D3DSURFACE_DESC d = {}; const char* kind = "-";
			if (t0 && t0->GetType() == D3DRTYPE_TEXTURE) ((IDirect3DTexture9*)t0)->GetLevelDesc(0, &d);
			if (g_bigTex(t0) || g_bigTex(t1)) kind = "shadow"; else if (g_waterRT && (t0 == g_waterRT || t1 == g_waterRT)) kind = "water";
			logf("draw vs %08X ps %08X tex0 %ux%u fmt %d plant %d special %s rt %ux%u\n", vh, ph, d.Width, d.Height, (int)d.Format, classifyTexture(t0), kind, g_rtW, g_rtH);
		}
	}
	// fog banks / light shafts: see-through prelit sheets without depth write -> soft edges where they meet surfaces
	if (fx.softFog && vh == 0xFA5AD90B && ph == 0x1E745F38 && mainPass && g_drawPrims >= 16 && softFogBind(dev)) return true;
	// shadows / water: a draw sampling one of the special render textures
	const bool sh0 = g_bigTex(t0), sh1 = g_bigTex(t1);
	const bool lm0 = t0 && g_lightMapRT.count((IDirect3DTexture9*)t0), lm1 = t1 && g_lightMapRT.count((IDirect3DTexture9*)t1);
	if (g_snapShadow && mainPass && (lm0 || lm1)) {   // F5: the dynamic light / shadow map as the engine drew it
		g_snapShadow = false; IDirect3DSurface9* ss = nullptr;
		if (SUCCEEDED(((IDirect3DTexture9*)(lm0 ? t0 : t1))->GetSurfaceLevel(0, &ss)) && ss) { D3DSURFACE_DESC sd; ss->GetDesc(&sd); saveSurfaceBMP(dev, ss, "6_shadow_texture", sd.Width >= 1024 ? 4 : 1); ss->Release(); }
	}
	const bool wa0 = g_waterRT && t0 == g_waterRT, wa1 = g_waterRT && t1 == g_waterRT;
	if ((lm0 || lm1) && fx.softShadows && ph) {   // character shadow maps (any size): soft edges + strength
		sprintf_s(name, "ps_%08X_soft", ph);
		if (IDirect3DPixelShader9* ps = extraPS(dev, name)) {
			DWORD f0 = 0, f1 = 0; dev->GetTextureStageState(0, D3DTSS_TEXTURETRANSFORMFLAGS, &f0); dev->GetTextureStageState(1, D3DTSS_TEXTURETRANSFORMFLAGS, &f1);
			D3DSURFACE_DESC sd = {}; ((IDirect3DTexture9*)(lm0 ? t0 : t1))->GetLevelDesc(0, &sd);
			// strength only where the projection DARKENS (subtract / multiply); additive light pools keep their brightness
			DWORD bop = D3DBLENDOP_ADD, sbl = 0, dbl = 0; dev->GetRenderState(D3DRS_BLENDOP, &bop); dev->GetRenderState(D3DRS_SRCBLEND, &sbl); dev->GetRenderState(D3DRS_DESTBLEND, &dbl);
			const bool darkens = bop == D3DBLENDOP_REVSUBTRACT || bop == D3DBLENDOP_SUBTRACT || (sbl == D3DBLEND_ZERO && (dbl == D3DBLEND_SRCCOLOR || dbl == D3DBLEND_INVSRCCOLOR)) || sbl == D3DBLEND_DESTCOLOR;
			{ static int nl = 0; if (nl < 6) { nl++; logf("shadow projection: blendop %u src %u dst %u -> %s\n", bop, sbl, dbl, darkens ? "darkening (strength applied)" : "adding light (strength not applied)"); } }
			const float P[8] = { 1.0f / float(max(1u, sd.Width)), fx.softness, g_time, darkens ? fx.shadowStrength : 1.0f, (f0 & D3DTTFF_PROJECTED) ? 1.f : 0.f, (f1 & D3DTTFF_PROJECTED) ? 1.f : 0.f, lm0 ? 1.f : 0.f, lm1 ? 1.f : 0.f };
			dev->SetPixelShaderConstantF(20, P, 2); o_SetPS(dev, ps); return true;
		}
	}
	if ((wa0 || wa1) && fx.water && ph && (vh == 0x803B1C15 || vh == 0x4EDDD831)) {
		sprintf_s(name, "ps_%08X_water", ph);
		IDirect3DPixelShader9* ps = extraPS(dev, name);
		IDirect3DVertexShader9* vs = extraVS(dev, vh == 0x803B1C15 ? "x_water_prelit" : "x_water_lit");
		if (ps && vs) {
			DWORD f0 = 0, f1 = 0; dev->GetTextureStageState(0, D3DTSS_TEXTURETRANSFORMFLAGS, &f0); dev->GetTextureStageState(1, D3DTSS_TEXTURETRANSFORMFLAGS, &f1);
			const float P[8] = { 0, fx.ripple, g_time, 1, (f0 & D3DTTFF_PROJECTED) ? 1.f : 0.f, (f1 & D3DTTFF_PROJECTED) ? 1.f : 0.f, wa0 ? 1.f : 0.f, wa1 ? 1.f : 0.f };
			dev->SetPixelShaderConstantF(20, P, 2); o_SetVS(dev, vs); o_SetPS(dev, ps); return true;
		}
	}
	// wind on plant cards
	if (fx.wind && (vh == 0xFA5AD90B || vh == 0x9B20F3E1 || vh == 0xB1A7DECE || vh == 0x1C17E68A)) {
		const int cls = classifyTexture(t0);
		if (cls) {
			IDirect3DVertexShader9* vs = extraVS(dev, (vh == 0xFA5AD90B || vh == 0x9B20F3E1) ? "x_wind_prelit" : "x_wind_lit");
			if (vs) {
				const float W[4] = { g_time, fx.windAmp * (cls == 2 ? 1.6f : 1.0f), (float)cls, 0 };
				dev->SetVertexShaderConstantF(100, W, 1); o_SetVS(dev, vs); return true;
			}
		}
	}
	// environment reflections on glossy bump-mapped props / statics: their specular pass (vs AF192D65 directional,
	// E00A3091 point light, ps FD431F43) gets view + up vectors and a gloss/Fresnel weighted night-sky reflection
	if (fx.reflect && ph == 0xFD431F43 && (vh == 0xAF192D65 || vh == 0xE00A3091)) {
		IDirect3DPixelShader9* ps = extraPS(dev, "ps_FD431F43_refl");
		IDirect3DVertexShader9* vs = extraVS(dev, vh == 0xAF192D65 ? "x_refl_dir" : "x_refl_point");
		if (ps && vs) { const float P[4] = { fx.reflStrength, 0, 0, 0 }; dev->SetPixelShaderConstantF(20, P, 1); o_SetVS(dev, vs); o_SetPS(dev, ps); return true; }
	}
	// micro relief on lightmapped world surfaces
	if (fx.detail && vh == 0x7B662945 && ph == 0xD4B5C60F && t0 && t0->GetType() == D3DRTYPE_TEXTURE) {
		if (IDirect3DPixelShader9* ps = extraPS(dev, "ps_D4B5C60F_detail")) {
			D3DSURFACE_DESC d; if (SUCCEEDED(((IDirect3DTexture9*)t0)->GetLevelDesc(0, &d))) {
				float P[8] = { 1.0f / d.Width, 1.0f / d.Height, fx.detailStrength, 0, 0, 0, 0, 0 };
				// lightmap (stage 1): smooth cubic filter, needs bilinear taps
				D3DSURFACE_DESC l; IDirect3DBaseTexture9* t1 = g_stageTex[1];
				if (fx.smoothLightmaps && t1 && t1->GetType() == D3DRTYPE_TEXTURE && SUCCEEDED(((IDirect3DTexture9*)t1)->GetLevelDesc(0, &l)) && l.Width >= 4 && l.Height >= 4) {
					const float k = (float)lightmapBlock((IDirect3DTexture9*)t1);
					P[4] = l.Width / k; P[5] = l.Height / k; P[6] = k / l.Width; P[7] = k / l.Height;
					o_SetSamplerState(dev, 1, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR); o_SetSamplerState(dev, 1, D3DSAMP_MINFILTER, D3DTEXF_LINEAR);
				}
				dev->SetPixelShaderConstantF(20, P, 2); o_SetPS(dev, ps); return true;
			}
		}
	}
	return false;
}
static void postDraw(IDirect3DDevice9* dev) { softFogUnbind(dev); o_SetVS(dev, effVS()); o_SetPS(dev, choosePS()); }

// ambient occlusion hand-off (defined with the post effects below): the game's 3D draws are counted per frame, and the
// first pre-transformed (XYZRHW, no vertex shader) draw into the back buffer after the 3D - the HUD, flares, letterbox -
// applies the occlusion first, so the HUD stays clean
static int g_sceneDraws = 0, g_sceneFrame = -1; static DWORD g_fvf = 0; static bool g_inPost = false;
static void aoTrigger(IDirect3DDevice9* dev, const char* where);
// diagnostics: F7 writes every see-through (blended) draw of the next frame to the log
static int g_blendLogFrame = -1;
static void logBlended(IDirect3DDevice9* dev, UINT prims)
{
	if (g_blendLogFrame != g_frame || !g_bbW || g_rtW != g_bbW || g_rtH != g_bbH) return;
	DWORD ab = 0, zw = 0, sb = 0, db = 0, at = 0, zf = 0; dev->GetRenderState(D3DRS_ALPHABLENDENABLE, &ab);
	if (!ab) {	// opaque draw: shaders, both textures and how they are filtered
		uint32_t vh = 0, ph = 0;
		if (g_curVS) { auto i = g_vsHash.find(g_curVS); if (i != g_vsHash.end()) vh = i->second; }
		if (g_curPS) { auto i = g_psHash.find(g_curPS); if (i != g_psHash.end()) ph = i->second; }
		D3DSURFACE_DESC a = {}, b = {}; IDirect3DBaseTexture9* t0 = g_stageTex[0], * t1 = g_stageTex[1];
		if (t0 && t0->GetType() == D3DRTYPE_TEXTURE) ((IDirect3DTexture9*)t0)->GetLevelDesc(0, &a);
		if (t1 && t1->GetType() == D3DRTYPE_TEXTURE) ((IDirect3DTexture9*)t1)->GetLevelDesc(0, &b);
		DWORD m0 = 0, n0 = 0, m1 = 0, n1 = 0; dev->GetSamplerState(0, D3DSAMP_MAGFILTER, &m0); dev->GetSamplerState(0, D3DSAMP_MINFILTER, &n0);
		dev->GetSamplerState(1, D3DSAMP_MAGFILTER, &m1); dev->GetSamplerState(1, D3DSAMP_MINFILTER, &n1);
		logf("solid draw vs %08X ps %08X fvf %X tex0 %ux%u fmt %d mag %u min %u | tex1 %ux%u fmt %d mag %u min %u | prims %u\n", vh, ph, g_curVS ? 0 : g_fvf,
			a.Width, a.Height, (int)a.Format, m0, n0, b.Width, b.Height, (int)b.Format, m1, n1, prims);
		return;
	}
	dev->GetRenderState(D3DRS_ZWRITEENABLE, &zw); dev->GetRenderState(D3DRS_SRCBLEND, &sb); dev->GetRenderState(D3DRS_DESTBLEND, &db);
	dev->GetRenderState(D3DRS_ALPHATESTENABLE, &at); dev->GetRenderState(D3DRS_ZFUNC, &zf);
	uint32_t vh = 0, ph = 0;
	if (g_curVS) { auto i = g_vsHash.find(g_curVS); if (i != g_vsHash.end()) vh = i->second; }
	if (g_curPS) { auto i = g_psHash.find(g_curPS); if (i != g_psHash.end()) ph = i->second; }
	IDirect3DBaseTexture9* t0 = g_stageTex[0]; D3DSURFACE_DESC d = {};
	if (t0 && t0->GetType() == D3DRTYPE_TEXTURE) ((IDirect3DTexture9*)t0)->GetLevelDesc(0, &d);
	logf("blend draw vs %08X ps %08X fvf %X tex0 %p %ux%u fmt %d src %u dst %u zwrite %u zfunc %u atest %u prims %u\n", vh, ph, g_curVS ? 0 : g_fvf, (void*)t0, d.Width, d.Height, (int)d.Format, sb, db, zw, zf, at, prims);
}
static int g_snap = -1;   // F5 state machine (see hk_Present)
static void logOffscreen(IDirect3DDevice9* dev, UINT prims)
{
	if (g_snap != 1 || (g_bbW && g_rtW == g_bbW && g_rtH == g_bbH)) return;
	static int n = 0; if (n > 400) return; n++;
	uint32_t vh = 0, ph = 0;
	if (g_curVS) { auto i = g_vsHash.find(g_curVS); if (i != g_vsHash.end()) vh = i->second; }
	if (g_curPS) { auto i = g_psHash.find(g_curPS); if (i != g_psHash.end()) ph = i->second; }
	DWORD ab = 0, sb = 0, db = 0, ze = 0, zf = 0, cw = 0; dev->GetRenderState(D3DRS_ALPHABLENDENABLE, &ab); dev->GetRenderState(D3DRS_SRCBLEND, &sb); dev->GetRenderState(D3DRS_DESTBLEND, &db);
	dev->GetRenderState(D3DRS_ZENABLE, &ze); dev->GetRenderState(D3DRS_ZFUNC, &zf); dev->GetRenderState(D3DRS_COLORWRITEENABLE, &cw);
	D3DVIEWPORT9 vp = {}; dev->GetViewport(&vp);
	logf("offscreen draw rt %ux%u vp %u,%u %ux%u vs %08X ps %08X fvf %X prims %u blend %u %u/%u z %u/%u colorwrite %X\n", g_rtW, g_rtH, vp.X, vp.Y, vp.Width, vp.Height, vh, ph, g_curVS ? 0 : g_fvf, prims, ab, sb, db, ze, zf, cw);
}
static inline void countDraw(IDirect3DDevice9* dev, UINT prims = 0)
{
	if (g_inPost) return;
	logOffscreen(dev, prims);
	g_drawPrims = prims;
	logBlended(dev, prims);
	if (g_curVS) {
		if (g_bbW && g_rtW == g_bbW && g_rtH == g_bbH) { if (g_sceneFrame != g_frame) { g_sceneFrame = g_frame; g_sceneDraws = 0; } g_sceneDraws++; }
	} else if ((g_fvf & D3DFVF_POSITION_MASK) == D3DFVF_XYZRHW) aoTrigger(dev, "the HUD");
}
static HRESULT STDMETHODCALLTYPE hk_DrawPrim(IDirect3DDevice9* dev, D3DPRIMITIVETYPE t, UINT a, UINT b)
{
	countDraw(dev, b);
	const bool ch = preDraw(dev); const HRESULT hr = o_DrawPrim(dev, t, a, b); if (ch) postDraw(dev); return hr;
}
static HRESULT STDMETHODCALLTYPE hk_DrawIdxPrim(IDirect3DDevice9* dev, D3DPRIMITIVETYPE t, INT bv, UINT mi, UINT nv, UINT si, UINT pc)
{
	countDraw(dev, pc);
	const bool ch = preDraw(dev); const HRESULT hr = o_DrawIdxPrim(dev, t, bv, mi, nv, si, pc); if (ch) postDraw(dev); return hr;
}
typedef HRESULT(STDMETHODCALLTYPE* DrawPrimUP_t)(IDirect3DDevice9*, D3DPRIMITIVETYPE, UINT, const void*, UINT);
typedef HRESULT(STDMETHODCALLTYPE* DrawIdxPrimUP_t)(IDirect3DDevice9*, D3DPRIMITIVETYPE, UINT, UINT, UINT, const void*, D3DFORMAT, const void*, UINT);
typedef HRESULT(STDMETHODCALLTYPE* SetFVF_t)(IDirect3DDevice9*, DWORD);
typedef HRESULT(STDMETHODCALLTYPE* SetDecl_t)(IDirect3DDevice9*, IDirect3DVertexDeclaration9*);
static DrawPrimUP_t o_DrawPrimUP; static DrawIdxPrimUP_t o_DrawIdxPrimUP; static SetFVF_t o_SetFVF; static SetDecl_t o_SetDecl;
static HRESULT STDMETHODCALLTYPE hk_DrawPrimUP(IDirect3DDevice9* dev, D3DPRIMITIVETYPE t, UINT n, const void* d, UINT st)
{
	countDraw(dev, n); return o_DrawPrimUP(dev, t, n, d, st);
}
static HRESULT STDMETHODCALLTYPE hk_DrawIdxPrimUP(IDirect3DDevice9* dev, D3DPRIMITIVETYPE t, UINT mi, UINT nv, UINT pc, const void* id, D3DFORMAT f, const void* vd, UINT st)
{
	countDraw(dev, pc); return o_DrawIdxPrimUP(dev, t, mi, nv, pc, id, f, vd, st);
}
static HRESULT STDMETHODCALLTYPE hk_SetFVF(IDirect3DDevice9* dev, DWORD f) { g_fvf = f; return o_SetFVF(dev, f); }
static HRESULT STDMETHODCALLTYPE hk_SetDecl(IDirect3DDevice9* dev, IDirect3DVertexDeclaration9* d) { g_fvf = 0; return o_SetDecl(dev, d); }

// ---- game state: Rayne's view mode (0 normal, 1 aura, 2 zoom, 3 slow-mo, 4 blood rage) and cutscene letterbox
typedef void(__fastcall* ViewMode_t)(int*, void*, float);
static ViewMode_t o_ViewMode; static volatile int g_viewMode = 0;
static void __fastcall hk_ViewMode(int* self, void* edx, float dt) { o_ViewMode(self, edx, dt); if (self) g_viewMode = self[1]; }
static int readLetterbox()
{
	__try { const BYTE* g = *(BYTE**)0x0062d6d0; return g ? *(int*)(g + 0x2f0) : 0; }
	__except (EXCEPTION_EXECUTE_HANDLER) { return 0; }
}
static void encodeFloat(float v, BYTE* b)
{
	if (!(v == v) || v == 0) { b[0] = b[1] = b[2] = 0; return; }
	int e; const float m = frexpf(fabsf(v), &e);
	int E = e - 1 + 64; if (E < 0) E = 0; if (E > 127) E = 127;
	int M = (int)((m * 2 - 1) * 65536); if (M < 0) M = 0; if (M > 65535) M = 65535;
	b[0] = (BYTE)((v < 0 ? 128 : 0) | E); b[1] = (BYTE)(M >> 8); b[2] = (BYTE)(M & 255);
}
// ---- engine-side HDR look (no ReShade): at Present the finished frame is copied, a bright pass is blurred at 1/4
// resolution (bloom) and composited back with a soft highlight shoulder, gentle filmic contrast and saturation.
// Own render targets live in D3DPOOL_DEFAULT -> released before the game's Reset. F10 toggles. Any failure turns it off.
static struct { int on = 1; float bloom = 0.32f, threshold = 0.6f, contrast = 0.18f, saturation = 1.08f, exposure = 1.0f; } hdr;
static IDirect3DTexture9* g_hScene = nullptr, * g_hA = nullptr, * g_hB = nullptr; static UINT g_hW = 0, g_hH = 0; static bool g_hFail = false;
template <class T> static void rel(T*& p) { if (p) { p->Release(); p = nullptr; } }
static void hdrRelease() { rel(g_hScene); rel(g_hA); rel(g_hB); g_hW = g_hH = 0; }
typedef HRESULT(STDMETHODCALLTYPE* Reset_t)(IDirect3DDevice9*, D3DPRESENT_PARAMETERS*);
static Reset_t o_Reset = nullptr;
static void depthRelease(IDirect3DDevice9* dev); static void depthSetup(IDirect3DDevice9* dev, const D3DPRESENT_PARAMETERS* pp);
static void logMemory(const char* why);
static HRESULT STDMETHODCALLTYPE hk_Reset(IDirect3DDevice9* dev, D3DPRESENT_PARAMETERS* pp)
{
	logMemory("before reset (alt-tab / mode change)");
	hdrRelease(); depthRelease(dev);
	const HRESULT hr = o_Reset(dev, pp);
	logf("reset: %s (%08X)\n", SUCCEEDED(hr) ? "ok" : "FAILED", (unsigned)hr);
	if (SUCCEEDED(hr)) depthSetup(dev, pp);
	logMemory("after reset");
	return hr;
}
static void hdrQuad(IDirect3DDevice9* dev, float w, float h)
{
	struct V { float x, y, z, rhw, u, v; } q[4] = { { -0.5f, -0.5f, 0, 1, 0, 0 }, { w - 0.5f, -0.5f, 0, 1, 1, 0 }, { -0.5f, h - 0.5f, 0, 1, 0, 1 }, { w - 0.5f, h - 0.5f, 0, 1, 1, 1 } };
	dev->SetFVF(D3DFVF_XYZRHW | D3DFVF_TEX1); dev->DrawPrimitiveUP(D3DPT_TRIANGLESTRIP, 2, q, sizeof(V));
}
// blood rage vision (smoothed in hk_Present from the view mode, 4 = blood rage), applied in the final HDR pass
static float g_rageFx = 0, g_beat = 0, g_rageStrength = 1.0f, g_dt = 0.016f;
static void hdrApply(IDirect3DDevice9* dev, IDirect3DSurface9* bb, UINT W, UINT H)
{
	if ((!hdr.on && g_rageFx < 0.002f) || g_hFail || W < 64 || H < 64) return;
	IDirect3DPixelShader9* psB = extraPS(dev, "x_hdr_bright"), * psU = extraPS(dev, "x_hdr_blur"), * psF = extraPS(dev, "x_hdr_final");
	if (!psB || !psU || !psF) { g_hFail = true; logf("hdr: shaders missing, off\n"); return; }
	if (W != g_hW || H != g_hH) {
		hdrRelease();
		const UINT w4 = max(1u, W / 4), h4 = max(1u, H / 4);
		if (FAILED(dev->CreateTexture(W, H, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_hScene, nullptr)) ||
			FAILED(dev->CreateTexture(w4, h4, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_hA, nullptr)) ||
			FAILED(dev->CreateTexture(w4, h4, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_hB, nullptr))) { hdrRelease(); g_hFail = true; logf("hdr: render targets failed, off\n"); return; }
		g_hW = W; g_hH = H; logf("hdr: on at %ux%u (F10 toggles)\n", W, H);
	}
	IDirect3DStateBlock9* sb = nullptr; if (FAILED(dev->CreateStateBlock(D3DSBT_ALL, &sb)) || !sb) return;
	IDirect3DSurface9* oldRT = nullptr, * oldDS = nullptr, * sS = nullptr, * sA = nullptr, * sB = nullptr;
	dev->GetRenderTarget(0, &oldRT); dev->GetDepthStencilSurface(&oldDS);
	g_hScene->GetSurfaceLevel(0, &sS); g_hA->GetSurfaceLevel(0, &sA); g_hB->GetSurfaceLevel(0, &sB);
	bool ok = sS && sA && sB && SUCCEEDED(dev->StretchRect(bb, nullptr, sS, nullptr, D3DTEXF_NONE));
	if (ok) {
		const float w4 = (float)(g_hW / 4), h4 = (float)(g_hH / 4);
		dev->SetDepthStencilSurface(nullptr);
		o_SetVS(dev, nullptr);
		const DWORD rs[][2] = { { D3DRS_ZENABLE, FALSE }, { D3DRS_ZWRITEENABLE, FALSE }, { D3DRS_ALPHABLENDENABLE, FALSE }, { D3DRS_ALPHATESTENABLE, FALSE },
			{ D3DRS_CULLMODE, D3DCULL_NONE }, { D3DRS_FOGENABLE, FALSE }, { D3DRS_STENCILENABLE, FALSE }, { D3DRS_COLORWRITEENABLE, 0xF },
			{ D3DRS_SRGBWRITEENABLE, FALSE }, { D3DRS_SCISSORTESTENABLE, FALSE }, { D3DRS_CLIPPING, TRUE } };
		for (auto& s : rs) dev->SetRenderState((D3DRENDERSTATETYPE)s[0], s[1]);
		for (DWORD st = 0; st < 2; st++) {
			dev->SetSamplerState(st, D3DSAMP_MINFILTER, D3DTEXF_LINEAR); dev->SetSamplerState(st, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR); dev->SetSamplerState(st, D3DSAMP_MIPFILTER, D3DTEXF_NONE);
			dev->SetSamplerState(st, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP); dev->SetSamplerState(st, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP); dev->SetSamplerState(st, D3DSAMP_SRGBTEXTURE, FALSE);
		}
		D3DVIEWPORT9 vp4 = { 0, 0, (DWORD)w4, (DWORD)h4, 0, 1 }, vpF = { 0, 0, g_hW, g_hH, 0, 1 };
		// 1) bright pass + downsample
		o_SetRenderTarget(dev, 0, sA); o_SetViewport(dev, &vp4); o_SetTexture(dev, 0, g_hScene); o_SetTexture(dev, 1, nullptr);
		{ const float c[8] = { hdr.threshold, 0, 0, 0, 1.0f / g_hW, 1.0f / g_hH, 0, 0 }; dev->SetPixelShaderConstantF(0, c, 2); }
		o_SetPS(dev, psB); hdrQuad(dev, w4, h4);
		// 2) blur horizontally, 3) vertically
		o_SetRenderTarget(dev, 0, sB); o_SetViewport(dev, &vp4); o_SetTexture(dev, 0, g_hA);
		{ const float c[4] = { 1.0f / w4, 0, 0, 0 }; dev->SetPixelShaderConstantF(0, c, 1); } o_SetPS(dev, psU); hdrQuad(dev, w4, h4);
		o_SetRenderTarget(dev, 0, sA); o_SetViewport(dev, &vp4); o_SetTexture(dev, 0, g_hB);
		{ const float c[4] = { 0, 1.0f / h4, 0, 0 }; dev->SetPixelShaderConstantF(0, c, 1); } hdrQuad(dev, w4, h4);
		// 4) composite into the back buffer
		o_SetRenderTarget(dev, 0, bb); o_SetViewport(dev, &vpF); o_SetTexture(dev, 0, g_hScene); o_SetTexture(dev, 1, g_hA);
		{ const float c[8] = { hdr.on ? hdr.bloom : 0, hdr.on ? hdr.contrast : 0, hdr.on ? hdr.saturation : 1, hdr.on ? hdr.exposure : 1,
			min(1.0f, g_rageFx * g_rageStrength), g_beat, (float)g_hW / g_hH, hdr.on ? 1.f : 0.f }; dev->SetPixelShaderConstantF(0, c, 2); }
		o_SetPS(dev, psF); hdrQuad(dev, (float)g_hW, (float)g_hH);
	} else { g_hFail = true; logf("hdr: back buffer copy failed, off\n"); }
	o_SetRenderTarget(dev, 0, oldRT); dev->SetDepthStencilSurface(oldDS);
	sb->Apply(); sb->Release();
	rel(sS); rel(sA); rel(sB); rel(oldRT); rel(oldDS);
}
static void loadHdrCfg()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	char t[8]; if (!GetPrivateProfileStringA("hdr", "enabled", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[hdr]\n; engine-side HDR look: bloom around bright lights + soft highlight roll-off + filmic contrast (F10 toggles in game)\n"
			"enabled=1\nbloom=0.32\nthreshold=0.6\ncontrast=0.18\nsaturation=1.08\nexposure=1.0\n", f); fclose(f); }
	}
	auto fl = [&](const char* k, float d) { char ds[32], b[64]; sprintf_s(ds, "%g", d); GetPrivateProfileStringA("hdr", k, ds, b, sizeof b, ini); return (float)atof(b); };
	hdr.on = GetPrivateProfileIntA("hdr", "enabled", 1, ini); hdr.bloom = fl("bloom", 0.32f); hdr.threshold = min(0.95f, fl("threshold", 0.6f));
	if (!GetPrivateProfileStringA("hdr", "bloodRage", "", t, sizeof t, ini)) WritePrivateProfileStringA("hdr", "bloodRage", "1.0", ini);
	g_rageStrength = fl("bloodRage", 1.0f);
	hdr.contrast = fl("contrast", 0.18f); hdr.saturation = fl("saturation", 1.08f); hdr.exposure = fl("exposure", 1.0f);
}

// ---- engine-side ambient occlusion (no ReShade). The game's depth buffer is swapped for a readable INTZ depth texture
// of the same size (the game still sees its own surface through Get/SetDepthStencilSurface). After the 3D scene and
// before the HUD: occlusion from the depth buffer at half resolution (12 samples in a world-space radius, normals rebuilt
// from depth, view-space positions from the projection rebuilt in captureCamera), a depth-aware blur, then multiplied
// into the frame. Fades out with distance (fog). F11 toggles. Any failure turns it off.
static struct { int on = 1; float radius = 2.0f, strength = 1.0f, fadeStart = 60.0f, fadeEnd = 250.0f, maxRadius = 0.08f; } ao;
static const D3DFORMAT FMT_INTZ = (D3DFORMAT)MAKEFOURCC('I', 'N', 'T', 'Z');
static IDirect3DTexture9* g_zTex = nullptr, * g_aoA = nullptr, * g_aoB = nullptr; static IDirect3DSurface9* g_zSurf = nullptr, * g_autoDS = nullptr;
static UINT g_aoW = 0, g_aoH = 0; static bool g_aoFail = false, g_intzOK = false; static int g_aoFrame = -1, g_aoLog = 0;
typedef HRESULT(STDMETHODCALLTYPE* SetDS_t)(IDirect3DDevice9*, IDirect3DSurface9*);
typedef HRESULT(STDMETHODCALLTYPE* GetDS_t)(IDirect3DDevice9*, IDirect3DSurface9**);
static SetDS_t o_SetDS; static GetDS_t o_GetDS;
static HRESULT STDMETHODCALLTYPE hk_SetDS(IDirect3DDevice9* dev, IDirect3DSurface9* s) { if (s && g_zSurf && s == g_autoDS) s = g_zSurf; return o_SetDS(dev, s); }
static HRESULT STDMETHODCALLTYPE hk_GetDS(IDirect3DDevice9* dev, IDirect3DSurface9** out)
{
	const HRESULT hr = o_GetDS(dev, out);
	if (SUCCEEDED(hr) && out && *out && g_zSurf && *out == g_zSurf && g_autoDS) { (*out)->Release(); *out = g_autoDS; g_autoDS->AddRef(); }
	return hr;
}
// camera motion blur (x_mblur.hlsl), done right after the occlusion, before the HUD. F8 toggles.
static struct { int on = 1; float strength = 0.25f, maxLength = 0.006f, nearStart = 12.0f, nearRange = 8.0f; } mb;
// anti-aliasing (x_fxaa.hlsl), after the motion blur, before the HUD. F4 toggles.
static struct { int on = 1; float subpixel = 0.5f, threshold = 0.125f; } aa;
static IDirect3DTexture9* g_mbTex = nullptr; static float g_prevCam[16]; static int g_prevCamFrame = -10;
static void depthRelease(IDirect3DDevice9* dev)
{
	rel(g_mbTex);
	if (g_zSurf) { IDirect3DSurface9* cur = nullptr; if (SUCCEEDED(o_GetDS(dev, &cur)) && cur) { if (cur == g_zSurf) o_SetDS(dev, g_autoDS); cur->Release(); } }
	rel(g_zSurf); rel(g_zTex); rel(g_autoDS); rel(g_aoA); rel(g_aoB); g_aoW = g_aoH = 0;
}
static void depthSetup(IDirect3DDevice9* dev, const D3DPRESENT_PARAMETERS* pp)
{
	if (!ao.on || g_aoFail) return;
	if (!g_intzOK) { g_aoFail = true; logf("ao: readable depth (INTZ) not supported, off\n"); return; }
	if (!pp || !pp->EnableAutoDepthStencil) { g_aoFail = true; logf("ao: game has no automatic depth buffer, off\n"); return; }
	if (pp->MultiSampleType != D3DMULTISAMPLE_NONE) { g_aoFail = true; logf("ao: multisampled depth buffer, off\n"); return; }
	IDirect3DSurface9* cur = nullptr; if (FAILED(o_GetDS(dev, &cur)) || !cur) { g_aoFail = true; logf("ao: no depth buffer bound, off\n"); return; }
	D3DSURFACE_DESC d; cur->GetDesc(&d);
	if (FAILED(dev->CreateTexture(d.Width, d.Height, 1, D3DUSAGE_DEPTHSTENCIL, FMT_INTZ, D3DPOOL_DEFAULT, &g_zTex, nullptr)) || !g_zTex ||
		FAILED(g_zTex->GetSurfaceLevel(0, &g_zSurf)) || !g_zSurf) { rel(g_zSurf); rel(g_zTex); cur->Release(); g_aoFail = true; logf("ao: depth texture failed, off\n"); return; }
	g_autoDS = cur; o_SetDS(dev, g_zSurf);
	logf("ao: depth buffer readable (INTZ %ux%u, game format %d)\n", d.Width, d.Height, (int)d.Format);
}
static void postQuad(IDirect3DDevice9* dev, float W, float H)
{
	struct V { float x, y, z, u, v; } q[4] = { { -1, 1, 0, 0, 0 }, { 1, 1, 0, 1, 0 }, { -1, -1, 0, 0, 1 }, { 1, -1, 0, 1, 1 } };
	const float off[4] = { -1.0f / W, 1.0f / H, 0, 0 }; o_SetVSConstF(dev, 0, off, 1);
	o_SetFVF(dev, D3DFVF_XYZ | D3DFVF_TEX1); o_DrawPrimUP(dev, D3DPT_TRIANGLESTRIP, 2, q, sizeof(V));
}
static void aoApply(IDirect3DDevice9* dev, const char* where)
{
	if ((!ao.on && !mb.on && !aa.on) || g_aoFail || !g_zTex) { g_aoFrame = g_frame; return; }
	static int rej = 0;
	if (g_sceneFrame != g_frame || g_sceneDraws < 40) return;          // 3D not drawn yet: a later 2D draw / Present retries
	if (g_camFrame != g_frame) { if (rej < 6) { rej++; logf("ao: skipped at %s - no camera this frame (%d 3D draws)\n", where, g_sceneDraws); } return; }
	g_aoFrame = g_frame;
	const float fx = g_cam[12], fy = g_cam[13], m33 = g_cam[14], m43 = g_cam[15];
	const float zA = m43 / (0.5f - m33), zB = m43 / (0.999f - m33);
	if (!(fx > 0.05f && fx < 50 && fy > 0.05f && fy < 50) || !(zA > 0 && zB > zA && _finite(zB))) {
		if (rej < 6) { rej++; logf("ao: skipped at %s - projection rejected (fx %g fy %g m33 %g m43 %g)\n", where, fx, fy, m33, m43); } return; }
	IDirect3DPixelShader9* psA = extraPS(dev, "x_ao"), * psB = extraPS(dev, "x_ao_blur"), * psC = extraPS(dev, "x_ao_apply");
	IDirect3DVertexShader9* vs = extraVS(dev, "x_post_vs");
	if (!psA || !psB || !psC || !vs) { g_aoFail = true; logf("ao: shaders missing, off\n"); return; }
	D3DSURFACE_DESC zd; g_zTex->GetLevelDesc(0, &zd);
	const UINT W = zd.Width, H = zd.Height, w2 = max(1u, W / 2), h2 = max(1u, H / 2);
	if (W != g_bbW || H != g_bbH) return;
	if (!g_aoA || g_aoW != w2 || g_aoH != h2) {
		rel(g_aoA); rel(g_aoB);
		if (FAILED(dev->CreateTexture(w2, h2, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_aoA, nullptr)) ||
			FAILED(dev->CreateTexture(w2, h2, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_aoB, nullptr))) { rel(g_aoA); rel(g_aoB); g_aoFail = true; logf("ao: render targets failed, off\n"); return; }
		g_aoW = w2; g_aoH = h2;
	}
	if (g_aoLog < 3) { g_aoLog++; logf("ao: applied before %s after %d 3D draws (fx %.3f fy %.3f m33 %.5f m43 %.5f)\n", where, g_sceneDraws, fx, fy, m33, m43); }
	IDirect3DStateBlock9* sb = nullptr; if (FAILED(dev->CreateStateBlock(D3DSBT_ALL, &sb)) || !sb) return;
	IDirect3DSurface9* oldRT = nullptr, * oldDS = nullptr, * sA = nullptr, * sB = nullptr;
	dev->GetRenderTarget(0, &oldRT); o_GetDS(dev, &oldDS);
	g_aoA->GetSurfaceLevel(0, &sA); g_aoB->GetSurfaceLevel(0, &sB);
	const DWORD fvf = g_fvf; g_inPost = true;
	if (oldRT && sA && sB) {
		o_SetDS(dev, nullptr);
		const DWORD rs[][2] = { { D3DRS_ZENABLE, FALSE }, { D3DRS_ZWRITEENABLE, FALSE }, { D3DRS_ALPHABLENDENABLE, FALSE }, { D3DRS_ALPHATESTENABLE, FALSE },
			{ D3DRS_CULLMODE, D3DCULL_NONE }, { D3DRS_FOGENABLE, FALSE }, { D3DRS_STENCILENABLE, FALSE }, { D3DRS_COLORWRITEENABLE, 0xF },
			{ D3DRS_SRGBWRITEENABLE, FALSE }, { D3DRS_SCISSORTESTENABLE, FALSE }, { D3DRS_CLIPPING, TRUE } };
		for (auto& s : rs) dev->SetRenderState((D3DRENDERSTATETYPE)s[0], s[1]);
		for (DWORD st = 0; st < 2; st++) {
			o_SetSamplerState(dev, st, D3DSAMP_MINFILTER, D3DTEXF_POINT); o_SetSamplerState(dev, st, D3DSAMP_MAGFILTER, D3DTEXF_POINT); o_SetSamplerState(dev, st, D3DSAMP_MIPFILTER, D3DTEXF_NONE);
			o_SetSamplerState(dev, st, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP); o_SetSamplerState(dev, st, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP); o_SetSamplerState(dev, st, D3DSAMP_SRGBTEXTURE, FALSE);
		}
		o_SetVS(dev, vs);
		if (ao.on) {
		// 1) occlusion at half resolution
		o_SetRenderTarget(dev, 0, sA); o_SetTexture(dev, 0, g_zTex); o_SetTexture(dev, 1, nullptr);
		{ const float c[12] = { fx, fy, m33, m43, 1.0f / W, 1.0f / H, ao.radius, ao.strength, ao.fadeStart, ao.fadeEnd, ao.maxRadius, 0 }; dev->SetPixelShaderConstantF(0, c, 3); }
		o_SetPS(dev, psA); postQuad(dev, (float)w2, (float)h2);
		// 2) depth-aware blur, horizontal then vertical
		o_SetRenderTarget(dev, 0, sB); o_SetTexture(dev, 0, g_aoA); o_SetTexture(dev, 1, g_zTex);
		{ const float c[8] = { 1.0f / w2, 0, 0, 0, fx, fy, m33, m43 }; dev->SetPixelShaderConstantF(0, c, 2); }
		o_SetPS(dev, psB); postQuad(dev, (float)w2, (float)h2);
		o_SetRenderTarget(dev, 0, sA); o_SetTexture(dev, 0, g_aoB);
		{ const float c[4] = { 0, 1.0f / h2, 0, 0 }; dev->SetPixelShaderConstantF(0, c, 1); }
		postQuad(dev, (float)w2, (float)h2);
		// 3) multiply into the frame
		o_SetRenderTarget(dev, 0, oldRT); o_SetTexture(dev, 0, g_aoA); o_SetTexture(dev, 1, nullptr);
		o_SetSamplerState(dev, 0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR); o_SetSamplerState(dev, 0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR);
		dev->SetRenderState(D3DRS_ALPHABLENDENABLE, TRUE); dev->SetRenderState(D3DRS_BLENDOP, D3DBLENDOP_ADD);
		dev->SetRenderState(D3DRS_SRCBLEND, D3DBLEND_ZERO); dev->SetRenderState(D3DRS_DESTBLEND, D3DBLEND_SRCCOLOR);
		o_SetPS(dev, psC); postQuad(dev, (float)W, (float)H);
		dev->SetRenderState(D3DRS_ALPHABLENDENABLE, FALSE);
		}
		// 4) camera motion blur: needs last frame's camera, skipped on camera cuts
		const float* P = g_prevCam; const float* Cm = g_cam;
		const float dpx = Cm[0] - P[0], dpy = Cm[1] - P[1], dpz = Cm[2] - P[2];
		const bool cut = dpx * dpx + dpy * dpy + dpz * dpz > 6 * 6 || Cm[9] * P[9] + Cm[10] * P[10] + Cm[11] * P[11] < 0.985f;   // snaps / jumps: no blur that frame
		IDirect3DPixelShader9* psM = mb.on && g_prevCamFrame == g_frame - 1 && !cut ? extraPS(dev, "x_mblur") : nullptr;
		if (psM) {
			IDirect3DTexture9* copy = (g_hScene && g_hW == W && g_hH == H) ? g_hScene : nullptr;   // HDR frame copy is free until Present
			if (!copy && !g_mbTex && FAILED(dev->CreateTexture(W, H, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_mbTex, nullptr))) { g_mbTex = nullptr; mb.on = 0; logf("motion blur: render target failed, off\n"); }
			if (!copy) copy = g_mbTex;
			IDirect3DSurface9* sM = nullptr;
			if (copy && SUCCEEDED(copy->GetSurfaceLevel(0, &sM)) && sM && SUCCEEDED(dev->StretchRect(oldRT, nullptr, sM, nullptr, D3DTEXF_NONE))) {
				o_SetRenderTarget(dev, 0, oldRT); o_SetTexture(dev, 0, copy); o_SetTexture(dev, 1, g_zTex);
				o_SetSamplerState(dev, 0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR); o_SetSamplerState(dev, 0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR);
				const float scale = mb.strength * 0.5f * (1.0f / 60.0f) / max(0.002f, g_dt);
				const float c[40] = { fx, fy, m33, m43, Cm[3], Cm[4], Cm[5], 0, Cm[6], Cm[7], Cm[8], 0, Cm[9], Cm[10], Cm[11], 0, dpx, dpy, dpz, 0,
					P[3], P[4], P[5], 0, P[6], P[7], P[8], 0, P[9], P[10], P[11], 0, P[12], P[13], scale, mb.maxLength, mb.nearStart, max(0.1f, mb.nearRange), 0, 0 };
				dev->SetPixelShaderConstantF(0, c, 10); o_SetPS(dev, psM); postQuad(dev, (float)W, (float)H);
				static bool logged = false; if (!logged) { logged = true; logf("motion blur: on (velocity scale %.2f)\n", scale); }
			}
			rel(sM);
		}
		// 5) anti-aliasing (FXAA) on the finished 3D image, before the HUD
		IDirect3DPixelShader9* psX = aa.on ? extraPS(dev, "x_fxaa") : nullptr;
		if (psX) {
			IDirect3DTexture9* copy = (g_hScene && g_hW == W && g_hH == H) ? g_hScene : nullptr;
			if (!copy && !g_mbTex && FAILED(dev->CreateTexture(W, H, 1, D3DUSAGE_RENDERTARGET, D3DFMT_A8R8G8B8, D3DPOOL_DEFAULT, &g_mbTex, nullptr))) { g_mbTex = nullptr; aa.on = 0; logf("aa: render target failed, off\n"); }
			if (!copy) copy = g_mbTex;
			IDirect3DSurface9* sX = nullptr;
			if (copy && SUCCEEDED(copy->GetSurfaceLevel(0, &sX)) && sX && SUCCEEDED(dev->StretchRect(oldRT, nullptr, sX, nullptr, D3DTEXF_NONE))) {
				o_SetRenderTarget(dev, 0, oldRT); o_SetTexture(dev, 0, copy); o_SetTexture(dev, 1, nullptr);
				o_SetSamplerState(dev, 0, D3DSAMP_MINFILTER, D3DTEXF_LINEAR); o_SetSamplerState(dev, 0, D3DSAMP_MAGFILTER, D3DTEXF_LINEAR);
				dev->SetRenderState(D3DRS_ALPHABLENDENABLE, FALSE);
				const float c[4] = { 1.0f / W, 1.0f / H, aa.subpixel, aa.threshold };
				dev->SetPixelShaderConstantF(0, c, 1); o_SetPS(dev, psX); postQuad(dev, (float)W, (float)H);
				static bool logged = false; if (!logged) { logged = true; logf("aa: on (FXAA before the HUD)\n"); }
			}
			rel(sX);
		}
	}
	memcpy(g_prevCam, g_cam, sizeof g_prevCam); g_prevCamFrame = g_frame;
	o_SetRenderTarget(dev, 0, oldRT); o_SetDS(dev, oldDS);
	sb->Apply(); sb->Release();
	rel(sA); rel(sB); rel(oldRT); rel(oldDS);
	g_fvf = fvf; g_inPost = false;
}
static void aoTrigger(IDirect3DDevice9* dev, const char* where)
{
	if (g_inPost || g_aoFrame == g_frame || !g_bbW || g_rtW != g_bbW || g_rtH != g_bbH) return;
	__try { aoApply(dev, where); } __except (EXCEPTION_EXECUTE_HANDLER) { g_aoFail = true; g_inPost = false; logf("ao: exception, off\n"); }
}
// soft fog sheets (see x_soft_ps.hlsl): the depth texture is unbound as depth buffer and sampled instead; the depth
// test is done in the shader (these draws never write depth, so nothing else changes)
static bool g_softOn = false; static DWORD g_softZ = TRUE;
// stage 3 is the lightmap of the main world shader: its sampler settings are saved and put back after each sheet
static const D3DSAMPLERSTATETYPE g_softSS[5] = { D3DSAMP_MINFILTER, D3DSAMP_MAGFILTER, D3DSAMP_MIPFILTER, D3DSAMP_ADDRESSU, D3DSAMP_ADDRESSV }; static DWORD g_softSV[5];
static bool softFogBind(IDirect3DDevice9* dev)
{
	if (!g_zSurf || !g_zTex || g_camFrame != g_frame) return false;
	DWORD ab = 0, zw = 1; dev->GetRenderState(D3DRS_ALPHABLENDENABLE, &ab); if (!ab) return false;
	dev->GetRenderState(D3DRS_ZWRITEENABLE, &zw); if (zw) return false;
	IDirect3DSurface9* cur = nullptr; o_GetDS(dev, &cur); const bool ours = cur == g_zSurf; if (cur) cur->Release(); if (!ours) return false;
	const float m33 = g_cam[14], m43 = g_cam[15], zA = m43 / (0.5f - m33), zB = m43 / (0.999f - m33);
	if (!(zA > 0 && zB > zA && _finite(zB))) return false;
	IDirect3DPixelShader9* ps = extraPS(dev, "x_soft_ps"); IDirect3DVertexShader9* vs = extraVS(dev, "x_soft_vs");
	if (!ps || !vs) return false;
	const float S[4] = { 0.5f / g_bbW, 0.5f / g_bbH, 0, 0 }; o_SetVSConstF(dev, 98, S, 1);
	const float P[4] = { m33, m43, fx.softDist, fx.softNear }; dev->SetPixelShaderConstantF(20, P, 1);
	dev->GetRenderState(D3DRS_ZENABLE, &g_softZ); dev->SetRenderState(D3DRS_ZENABLE, FALSE);
	o_SetDS(dev, nullptr); o_SetTexture(dev, 3, g_zTex);
	for (int i = 0; i < 5; i++) dev->GetSamplerState(3, g_softSS[i], &g_softSV[i]);
	o_SetSamplerState(dev, 3, D3DSAMP_MINFILTER, D3DTEXF_POINT); o_SetSamplerState(dev, 3, D3DSAMP_MAGFILTER, D3DTEXF_POINT); o_SetSamplerState(dev, 3, D3DSAMP_MIPFILTER, D3DTEXF_NONE);
	o_SetSamplerState(dev, 3, D3DSAMP_ADDRESSU, D3DTADDRESS_CLAMP); o_SetSamplerState(dev, 3, D3DSAMP_ADDRESSV, D3DTADDRESS_CLAMP);
	o_SetVS(dev, vs); o_SetPS(dev, ps); g_softOn = true;
	static bool logged = false; if (!logged) { logged = true; logf("soft fog: first sheet softened (%u triangles)\n", g_drawPrims); }
	return true;
}
static void softFogUnbind(IDirect3DDevice9* dev)
{
	if (!g_softOn) return; g_softOn = false;
	for (int i = 0; i < 5; i++) o_SetSamplerState(dev, 3, g_softSS[i], g_softSV[i]);
	o_SetTexture(dev, 3, g_stageTex[3]); o_SetDS(dev, g_zSurf); dev->SetRenderState(D3DRS_ZENABLE, g_softZ);
}
static void loadAoCfg()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	char t[8]; if (!GetPrivateProfileStringA("ao", "enabled", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[ao]\n; ambient occlusion: soft contact shadows in corners, under props and around characters (F11 toggles in game)\n"
			"enabled=1\n; reach in game units (~feet), darkness, distance where it starts / finishes fading out, largest on-screen size (fraction of screen height)\n"
			"radius=2.0\nstrength=1.0\nfadeStart=60\nfadeEnd=250\nmaxRadius=0.08\n", f); fclose(f); }
	}
	auto fl = [&](const char* k, float d) { char ds[32], b[64]; sprintf_s(ds, "%g", d); GetPrivateProfileStringA("ao", k, ds, b, sizeof b, ini); return (float)atof(b); };
	if (!GetPrivateProfileStringA("motionblur", "enabled", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[motionblur]\n; camera motion blur (F8 toggles in game); strength 1 = film-like half-frame shutter at 60 fps\nenabled=1\nstrength=0.25\n"
			"; longest blur (fraction of the screen width); distance where blur starts / fully applies (keeps Rayne sharp)\nmaxLength=0.006\nnearStart=12\nnearRange=8\n", f); fclose(f); }
	}
	{ auto fm = [&](const char* k, float d) { char ds[32], b[64]; sprintf_s(ds, "%g", d); GetPrivateProfileStringA("motionblur", k, ds, b, sizeof b, ini); return (float)atof(b); };
	  mb.on = GetPrivateProfileIntA("motionblur", "enabled", 1, ini); mb.strength = fm("strength", 0.25f); mb.maxLength = fm("maxLength", 0.006f); mb.nearStart = fm("nearStart", 12.0f); mb.nearRange = fm("nearRange", 8.0f); }
	if (!GetPrivateProfileStringA("aa", "enabled", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[aa]\n; anti-aliasing (FXAA) on the 3D image, HUD stays sharp (F4 toggles in game)\nenabled=1\n; smoothing of single-pixel detail 0..1; edge sensitivity (lower = more edges)\nsubpixel=0.5\nthreshold=0.125\n", f); fclose(f); }
	}
	{ char b[32]; aa.on = GetPrivateProfileIntA("aa", "enabled", 1, ini);
	  GetPrivateProfileStringA("aa", "subpixel", "0.5", b, sizeof b, ini); aa.subpixel = (float)atof(b);
	  GetPrivateProfileStringA("aa", "threshold", "0.125", b, sizeof b, ini); aa.threshold = (float)atof(b); }
	ao.on = GetPrivateProfileIntA("ao", "enabled", 1, ini); ao.radius = fl("radius", 2.0f); ao.strength = fl("strength", 1.0f);
	ao.fadeStart = fl("fadeStart", 60.0f); ao.fadeEnd = max(ao.fadeStart + 1, fl("fadeEnd", 250.0f)); ao.maxRadius = fl("maxRadius", 0.08f);
}

static void logMemory(const char* why)
{
	PROCESS_MEMORY_COUNTERS_EX pm = { sizeof pm }; GetProcessMemoryInfo(GetCurrentProcess(), (PROCESS_MEMORY_COUNTERS*)&pm, sizeof pm);
	SIZE_T freeTotal = 0, freeMax = 0; MEMORY_BASIC_INFORMATION mi; BYTE* a = nullptr;
	while (VirtualQuery(a, &mi, sizeof mi) == sizeof mi) { if (mi.State == MEM_FREE) { freeTotal += mi.RegionSize; if (mi.RegionSize > freeMax) freeMax = mi.RegionSize; } a = (BYTE*)mi.BaseAddress + mi.RegionSize; if (!a) break; }
	logf("memory (%s): private %u MB, address space used %u MB, free %u MB, largest free block %u MB\n", why, (unsigned)(pm.PrivateUsage >> 20),
		(unsigned)((0x100000000ull - freeTotal) >> 20), (unsigned)(freeTotal >> 20), (unsigned)(freeMax >> 20));
}
// ---- F5 diagnostic snapshots (plugins\snap_*.bmp): the same view with each effect switched off in turn, plus the
// character shadow texture as the engine drew it. Each state applies to the next frame and is captured at its Present.
static void saveSurfaceBMP(IDirect3DDevice9* dev, IDirect3DSurface9* src, const char* name, int sc)
{
	D3DSURFACE_DESC d; if (!src || FAILED(src->GetDesc(&d))) return;
	IDirect3DSurface9* sys = nullptr;
	if (FAILED(dev->CreateOffscreenPlainSurface(d.Width, d.Height, d.Format, D3DPOOL_SYSTEMMEM, &sys, nullptr)) || !sys) { logf("snapshot %s: no memory surface (format %d)\n", name, (int)d.Format); return; }
	D3DLOCKED_RECT lr;
	if (SUCCEEDED(dev->GetRenderTargetData(src, sys)) && SUCCEEDED(sys->LockRect(&lr, nullptr, D3DLOCK_READONLY))) {
		const int W = d.Width / sc, H = d.Height / sc, rs = (W * 3 + 3) & ~3;
		std::vector<BYTE> px(rs * H);
		for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
			const BYTE* p = (const BYTE*)lr.pBits + (size_t)(y * sc) * lr.Pitch + (size_t)(x * sc) * 4; BYTE* o = &px[(H - 1 - y) * rs + x * 3];
			o[0] = p[0]; o[1] = p[1]; o[2] = p[2];
		}
		sys->UnlockRect();
		char path[MAX_PATH]; sprintf_s(path, "%ssnap_%s.bmp", g_dir, name);
		FILE* f = nullptr; fopen_s(&f, path, "wb");
		if (f) { BITMAPFILEHEADER fh = { 0x4D42, (DWORD)(54 + px.size()), 0, 0, 54 }; BITMAPINFOHEADER ih = { 40, W, H, 1, 24, 0, (DWORD)px.size() };
			fwrite(&fh, 14, 1, f); fwrite(&ih, 40, 1, f); fwrite(px.data(), px.size(), 1, f); fclose(f); logf("snapshot saved: %s (%dx%d, format %d)\n", path, W, H, (int)d.Format); }
	} else logf("snapshot %s: copy failed (format %d)\n", name, (int)d.Format);
	sys->Release();
}
 static struct { int ao, hdr, mb; bool repl; int aa; } g_snapSave;
static const char* g_snapName[6] = { "1_everything_on", "2_ambient_occlusion_off", "3_hdr_off", "4_plugin_shaders_off", "5_motion_blur_off", "7_antialiasing_off" };
static void snapRestore() { ao.on = g_snapSave.ao; hdr.on = g_snapSave.hdr; mb.on = g_snapSave.mb; g_useRepl = g_snapSave.repl; aa.on = g_snapSave.aa; }
static void snapState(int i) { snapRestore(); if (i == 1) ao.on = 0; else if (i == 2) hdr.on = 0; else if (i == 3) g_useRepl = false; else if (i == 4) mb.on = 0; else if (i == 5) aa.on = 0; }
static HRESULT STDMETHODCALLTYPE hk_Present(IDirect3DDevice9* dev, const RECT* a, const RECT* b, HWND w, const RGNDATA* r)
{
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F5) & 0x8000) != 0;
	  if (k && !prev && g_snap < 0) { g_snapSave = { ao.on, hdr.on, mb.on, g_useRepl, aa.on }; g_snap = 0; g_snapShadow = true; logf("---- F5: snapshots\n"); } prev = k; }
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F10) & 0x8000) != 0; if (k && !prev) { hdr.on = !hdr.on; g_hFail = false; logf("hdr: %s\n", hdr.on ? "on" : "off"); } prev = k; }
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F6) & 0x8000) != 0; if (k && !prev) { anim.on = !anim.on; logf("animation smoothing: %s\n", anim.on ? "on" : "off"); } prev = k; }
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F4) & 0x8000) != 0; if (k && !prev) { aa.on = !aa.on; logf("aa: %s\n", aa.on ? "on" : "off"); } prev = k; }
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F8) & 0x8000) != 0; if (k && !prev) { mb.on = !mb.on; logf("motion blur: %s\n", mb.on ? "on" : "off"); } prev = k; }
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F11) & 0x8000) != 0; if (k && !prev) { ao.on = !ao.on; logf("ao: %s\n", ao.on ? "on" : "off"); } prev = k; }
	{ static bool prev = false; const bool k = (GetAsyncKeyState(VK_F7) & 0x8000) != 0; if (k && !prev) { g_blendLogFrame = g_frame + 1; logf("---- F7: see-through draws of frame %d\n", g_frame + 1); } prev = k; }
	{ static DWORD lastMem = 0; const DWORD now = GetTickCount(); if (now - lastMem > 20000) { lastMem = now; logMemory("running"); } }
	// character shadows: the engine option "Dynamic shadows" (gameRenderShadows, int at 0x1F634EC) - kept on
	if (cfg.forceShadows) { __try { volatile int* rs = (volatile int*)0x01F634EC; if (*rs == 0) { static int nl = 0; if (nl++ < 3) logf("shadows: engine option 'Dynamic shadows' was off -> on\n"); *rs = 1; } } __except (EXCEPTION_EXECUTE_HANDLER) {} }
	if (g_frame == 900) logf("ao: frame check - 3D draws %d this frame, camera %s, occlusion %s, depth %s\n", g_sceneFrame == g_frame ? g_sceneDraws : -1,
		g_camFrame == g_frame ? "found" : "missing", g_aoFrame == g_frame ? "placed" : "not placed yet", g_zTex ? "readable" : "not readable");
	if (g_aoFrame != g_frame) aoTrigger(dev, "the end of the frame");   // no HUD draw this frame: apply at the end of the frame
	LARGE_INTEGER q; QueryPerformanceCounter(&q);
	{	const float t = (float)fmod(q.QuadPart / g_freq - g_t0, 3600.0); float dt = t - g_time; if (!(dt > 0 && dt < 0.25f)) dt = 0.016f; g_time = t; g_dt = dt;
		const float target = (g_viewMode == 4 && g_rageStrength > 0) ? 1.f : 0.f; g_rageFx += (target - g_rageFx) * (1 - expf(-dt / 0.3f));
		const float b1 = max(0.f, sinf(t * 7.5f)), b2 = max(0.f, sinf(t * 7.5f - 1.1f)); g_beat = powf(b1, 6) + 0.6f * powf(b2, 6); }
	IDirect3DSurface9* bb = nullptr;
	if (SUCCEEDED(dev->GetBackBuffer(0, 0, D3DBACKBUFFER_TYPE_MONO, &bb)) && bb) {
		D3DSURFACE_DESC d; if (SUCCEEDED(bb->GetDesc(&d))) { g_bbW = d.Width; g_bbH = d.Height; }
		const DWORD fvf = g_fvf; g_inPost = true;
		__try { hdrApply(dev, bb, g_bbW, g_bbH); } __except (EXCEPTION_EXECUTE_HANDLER) { g_hFail = true; logf("hdr: exception, off\n"); }
		g_fvf = fvf; g_inPost = false;
		if (fx.gameState && g_bbW > 32) {
			const bool camNow = g_camOK && (g_frame - g_camFrame) < 3;
			const int lb = readLetterbox();
			BYTE px[17][3];
			px[0][0] = (BYTE)(min(max(g_viewMode, 0), 7) * 20); px[0][1] = (BYTE)(32 + (camNow ? 64 : 0) + (lb ? 128 : 0)); px[0][2] = 0xA5;
			for (int i = 0; i < 16; i++) encodeFloat(g_cam[i], px[i + 1]);
			for (int i = 0; i < 17; i++) { RECT rc = { i, 0, i + 1, 1 }; dev->ColorFill(bb, &rc, D3DCOLOR_XRGB(px[i][0], px[i][1], px[i][2])); }
		}
		if (g_snap >= 0) {
			if (g_snap >= 1) saveSurfaceBMP(dev, bb, g_snapName[g_snap - 1], 2);   // frame rendered in state g_snap-1
			if (g_snap < 6) snapState(g_snap); else { snapRestore(); g_snap = -2; logf("---- F5: done\n"); }
			g_snap++;
		}
		bb->Release();
	}
	g_frame++;
	return o_Present(dev, a, b, w, r);
}

static bool g_devHooked = false;
static HRESULT STDMETHODCALLTYPE hk_CreateDevice(IDirect3D9* d3d, UINT a, D3DDEVTYPE t, HWND w, DWORD f, D3DPRESENT_PARAMETERS* pp, IDirect3DDevice9** out)
{
	const HRESULT hr = o_CreateDevice(d3d, a, t, w, f, pp, out);
	if (SUCCEEDED(hr) && out && *out && !g_devHooked) {
		g_devHooked = true;
		g_shadowScale = max(1, min(8, cfg.shadowScale));
		D3DCAPS9 caps; if (SUCCEEDED((*out)->GetDeviceCaps(&caps))) g_maxAniso = (DWORD)min((int)caps.MaxAnisotropy, cfg.aniso > 0 ? cfg.aniso : 1);
		void** vt = *(void***)*out;
		MH_CreateHook(vt[69], (void*)&hk_SetSamplerState, (void**)&o_SetSamplerState);
		MH_CreateHook(vt[106], (void*)&hk_CreatePS, (void**)&o_CreatePS);
		MH_CreateHook(vt[91], (void*)&hk_CreateVS, (void**)&o_CreateVS);
		MH_CreateHook(vt[107], (void*)&hk_SetPS, (void**)&o_SetPS);
		MH_CreateHook(vt[92], (void*)&hk_SetVS, (void**)&o_SetVS);
		MH_CreateHook(vt[23], (void*)&hk_CreateTexture, (void**)&o_CreateTexture);
		MH_CreateHook(vt[47], (void*)&hk_SetViewport, (void**)&o_SetViewport);
		MH_CreateHook(vt[37], (void*)&hk_SetRenderTarget, (void**)&o_SetRenderTarget);
		MH_CreateHook(vt[29], (void*)&hk_CreateDS, (void**)&o_CreateDS);
		MH_CreateHook(vt[65], (void*)&hk_SetTexture, (void**)&o_SetTexture);
		MH_CreateHook(vt[94], (void*)&hk_SetVSConstF, (void**)&o_SetVSConstF);
		MH_CreateHook(vt[81], (void*)&hk_DrawPrim, (void**)&o_DrawPrim);
		MH_CreateHook(vt[82], (void*)&hk_DrawIdxPrim, (void**)&o_DrawIdxPrim);
		MH_CreateHook(vt[17], (void*)&hk_Present, (void**)&o_Present);
		MH_CreateHook(vt[16], (void*)&hk_Reset, (void**)&o_Reset);
		MH_CreateHook(vt[83], (void*)&hk_DrawPrimUP, (void**)&o_DrawPrimUP);
		MH_CreateHook(vt[84], (void*)&hk_DrawIdxPrimUP, (void**)&o_DrawIdxPrimUP);
		MH_CreateHook(vt[89], (void*)&hk_SetFVF, (void**)&o_SetFVF);
		MH_CreateHook(vt[87], (void*)&hk_SetDecl, (void**)&o_SetDecl);
		MH_CreateHook(vt[39], (void*)&hk_SetDS, (void**)&o_SetDS);
		MH_CreateHook(vt[40], (void*)&hk_GetDS, (void**)&o_GetDS);
		// sharper water reflection only while the game's depth buffer still covers the bigger texture
		const UINT bw = pp ? pp->BackBufferWidth : 0, bh = pp ? pp->BackBufferHeight : 0;
		g_waterK = max(1, min(2, cfg.waterScale)); if (min(bw, bh) < 1024u * g_waterK) g_waterK = 1;
		g_intzOK = d3d && SUCCEEDED(d3d->CheckDeviceFormat(a, t, D3DFMT_X8R8G8B8, D3DUSAGE_DEPTHSTENCIL, D3DRTYPE_TEXTURE, FMT_INTZ));
		MH_EnableHook(MH_ALL_HOOKS);
		loadHdrCfg(); loadAoCfg();
		__try { depthSetup(*out, pp); } __except (EXCEPTION_EXECUTE_HANDLER) { g_aoFail = true; logf("ao: setup exception, off\n"); }
		logf("water reflection texture: %u\n", 1024u * g_waterK);
		logf("device hooked: anisotropy %u (hardware max %u), trilinear %d\n", g_maxAniso, (unsigned)caps.MaxAnisotropy, cfg.trilinear);
	}
	return hr;
}

static bool g_d3dHooked = false;
static IDirect3D9* WINAPI hk_Direct3DCreate9(UINT sdk)
{
	IDirect3D9* d3d = o_Direct3DCreate9(sdk);
	if (d3d && !g_d3dHooked) {
		g_d3dHooked = true;
		void** vt = *(void***)d3d;
		MH_CreateHook(vt[16], (void*)&hk_CreateDevice, (void**)&o_CreateDevice);
		MH_EnableHook(MH_ALL_HOOKS);
		logf("Direct3DCreate9 hooked -> CreateDevice\n");
	}
	return d3d;
}

// ---- frame rate. The engine's limiter (0x4713E0) waits until 1179648/N timer ticks have passed, N = 60 in play and
// 30 while the letterbox is up (game+0x2f0). Everything after it runs on the measured delta time, so raising N only
// needs the 16 bytes that pick N replaced: mov eax,[esi+2f0] / neg / sbb / and -30 / add 60  ->  call fpsPick + nops.
static int g_fps = 60, g_cutFps = 30;
__declspec(naked) static void fpsPick()
{
	__asm {
		mov eax, g_fps
		cmp dword ptr [esi + 0x2f0], 0
		je done
		mov eax, g_cutFps
	done:
		ret
	}
}
static void patchFps()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	char t[8]; if (!GetPrivateProfileStringA("timing", "fps", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[timing]\n; frame rate cap in gameplay (original 60) and in cutscenes / letterbox (original 30); 0 = leave the original\n"
			"; with V-Sync and no G-Sync pick a divisor of your refresh rate (180 Hz: 60, 90, 180)\nfps=120\ncutsceneFps=60\n", f); fclose(f); }
	}
	int fps = GetPrivateProfileIntA("timing", "fps", 120, ini), cut = GetPrivateProfileIntA("timing", "cutsceneFps", 60, ini);
	if (fps <= 0) { logf("fps: original limiter kept\n"); return; }
	g_fps = fps < 30 ? 30 : fps > 1000 ? 1000 : fps;
	g_cutFps = cut <= 0 ? 30 : cut > 1000 ? 1000 : cut;
	BYTE* p = (BYTE*)GetModuleHandleA(nullptr) + (0x004713e6 - 0x400000);
	logf("fps: exe base %p, limiter bytes", GetModuleHandleA(nullptr)); for (int i = 0; i < 16; i++) logf(" %02x", p[i]); logf("\n");
	static const BYTE expect[16] = { 0x8b, 0x86, 0xf0, 0x02, 0x00, 0x00, 0xf7, 0xd8, 0x1b, 0xc0, 0x83, 0xe0, 0xe2, 0x83, 0xc0, 0x3c };
	if (memcmp(p, expect, 16) != 0) {
		BYTE* base = (BYTE*)GetModuleHandleA(nullptr); p = nullptr;
		for (BYTE* q = base + 0x1000; q < base + 0x1b8000 - 16; q++) if (q[0] == 0x8b && memcmp(q, expect, 16) == 0) { p = q; break; }
		if (!p) { logf("fps: limiter code not found, not patched\n"); return; }
		logf("fps: limiter found by search at %p\n", p);
	}
	DWORD old; VirtualProtect(p, 16, PAGE_EXECUTE_READWRITE, &old);
	p[0] = 0xe8; *(int*)(p + 1) = (int)((BYTE*)&fpsPick - (p + 5));
	memset(p + 5, 0x90, 11);
	VirtualProtect(p, 16, old, &old); FlushInstructionCache(GetCurrentProcess(), p, 16);
	logf("fps: cap %d (cutscenes %d)\n", g_fps, g_cutFps);
}

// ---- Rayne's face and body life. BR1 has no eyelid / eyeball bones; the ported BR2 Rayne is skinned so that
//   bip01 brow          = upper eyelids          (blink, blood-rage squint)
//   bip01 l/r hair_b01  = eyeballs, joint at the eye centre (glances)      [chains removed from RAYNE.JUG physics]
//   bip01 l/r hair_e01  = left / right brow      (blood rage furrow)
//   bip01 ulip/llip/cornerlip (lip sync bones)   (blood rage snarl, added on top of lip sync)
//   bip01 spine2        (breathing, a small extra rotation on top of the animation)
// Applied after the per-character update (0x430820: ... lip sync 0x42f2f0 ...) for the player only.
// Skeleton instance = character+0x348, pose = [inst+0x70] + bone*40 (quat wxyz, scale xyz, translation xyz, in the
// parent frame; bind frames are world aligned: +Y up, +Z forward).
// 0x5269b0(inst) -> model, 0x525c50(model, name, 0) -> bone index, 0x5284c0(inst, bone, pose) sets + marks dirty.
typedef void(__fastcall* CharUpdate_t)(void* ch, void* edx, float dt);
typedef void*(__thiscall* GetModel_t)(void* inst);
typedef int(__thiscall* BoneByName_t)(void* model, const char* name, int flag);
typedef void(__thiscall* SetBone_t)(void* inst, int bone, float* pose);
static CharUpdate_t o_CharUpdate = nullptr;
static struct { int blink = 1, eyes = 1, expressions = 1, breathing = 1; float dist = 0.034f, minGap = 2.5f, maxGap = 6.0f, eyeRange = 12, breath = 1; } face;
static double nowSec() { LARGE_INTEGER c; QueryPerformanceCounter(&c); return c.QuadPart / g_freq; }
static float frand() { return (float)(rand() % 10000) / 10000.0f; }

// one driven bone: the animation may or may not rewrite it each frame -> take a new base only when it changed
struct Driven { const char* name; int idx; float base[10], last[10]; bool have; };
enum { B_LIDS, B_EYE_L, B_EYE_R, B_BROW_L, B_BROW_R, B_ULIP, B_LLIP, B_CORNER, B_SPINE, B_COUNT };
static Driven g_drv[B_COUNT] = { {"bip01 brow", -1}, {"bip01 l hair_b01", -1}, {"bip01 r hair_b01", -1}, {"bip01 l hair_e01", -1},
	{"bip01 r hair_e01", -1}, {"bip01 ulip", -1}, {"bip01 llip", -1}, {"bip01 cornerlip", -1}, {"bip01 spine2", -1} };
static void* g_faceModel = nullptr;

static double g_blinkNext = 0, g_blinkStart = -10; static int g_blinkDouble = 0;
static float blinkAmount(double t)
{
	if (t >= g_blinkNext) { g_blinkStart = t; g_blinkNext = t + face.minGap + frand() * (face.maxGap - face.minGap); if (frand() < 0.15f) g_blinkDouble = 1; }
	if (g_blinkDouble && t - g_blinkStart > 0.32) { g_blinkDouble = 0; g_blinkStart = t; }
	double s = t - g_blinkStart; // close 70 ms, hold 30 ms, open 130 ms
	if (s < 0) return 0;
	if (s < 0.07) { float x = (float)(s / 0.07); return x * x; }
	if (s < 0.10) return 1;
	if (s < 0.23) { float x = 1 - (float)((s - 0.10) / 0.13); return x * x * (3 - 2 * x); }
	return 0;
}
// eye glances: a new fixation every 0.5..2.5 s (often back to the centre), reached with a fast saccade
static float g_gazeT[2] = { 0, 0 }, g_gaze[2] = { 0, 0 }; static double g_gazeNext = 0;
static void updateGaze(double t, float dt, float range)
{
	if (t >= g_gazeNext) {
		bool centre = frand() < 0.45f;
		g_gazeT[0] = centre ? (frand() - 0.5f) * 0.15f * range : (frand() * 2 - 1) * range;
		g_gazeT[1] = centre ? 0 : (frand() * 2 - 1) * range * 0.45f;
		g_gazeNext = t + 0.5 + frand() * 2.0;
	}
	float k = 1 - expf(-dt / 0.03f);
	for (int i = 0; i < 2; i++) g_gaze[i] += (g_gazeT[i] - g_gaze[i]) * k;
}
static void qmul(const float* a, const float* b, float* r) // Hamilton product, (w, x, y, z) like the engine (0x57f610)
{
	r[0] = a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3];
	r[1] = a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2];
	r[2] = a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1];
	r[3] = a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0];
}
static void qaxis(float x, float y, float z, float ang, float* q) { float s = sinf(ang * 0.5f); q[0] = cosf(ang * 0.5f); q[1] = x * s; q[2] = y * s; q[3] = z * s; }

// ---- smooth animation transitions (inertialization), every character. Inside one animation the engine already
// interpolates keys every update; the stiff moments are the switches (idle -> run, attack -> recover, hit reactions)
// where bones jump to the new animation's pose in one frame. When a bone's rotation jumps (far more than it moved the
// frame before), the jump is stored as an offset and decayed to zero over ~blendTime: the bone eases from where it was
// into the new animation. Rotations only (bone 0 / translations untouched, so movement and positions stay exact).
// Skeleton instance (character+0x348): pose = [inst+0x70] (10 floats per bone), bone count = [inst+0x1CC];
// 0x527B30(inst, -1) marks every bone changed.
typedef void(__thiscall* MarkBones_t)(void* inst, int bone);
struct AnimState { int bones = 0; std::vector<float> raw, out, off, lastDelta; };
static std::unordered_map<void*, AnimState> g_anim;
static inline void qnorm(float* q) { const float l = sqrtf(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]); if (l > 1e-8f) for (int i = 0; i < 4; i++) q[i] /= l; }
static inline float qangle(const float* a, const float* b) { float d = fabsf(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]); if (d > 1) d = 1; return 2 * acosf(d); }
static void qslerpIdentity(float* q, float t)   // q -> toward (1,0,0,0) by t (nlerp, short way)
{
	if (q[0] < 0) for (int i = 0; i < 4; i++) q[i] = -q[i];
	q[0] += (1 - q[0]) * t; for (int i = 1; i < 4; i++) q[i] *= 1 - t; qnorm(q);
}
static void smoothPose(void* ch, float dt)
{
	if (!anim.on) return;
	BYTE* inst = (BYTE*)ch + 0x348;
	float* poses = *(float**)(inst + 0x70); const int n = *(int*)(inst + 0x1CC);
	if (!poses || n <= 1 || n > 256) return;
	if (g_anim.size() > 300) g_anim.clear();
	AnimState& s = g_anim[ch];
	if (s.bones != n) { s.bones = n; s.raw.assign(poses, poses + n * 10); s.out.assign(poses, poses + n * 10); s.off.assign(n * 4, 0); for (int b = 0; b < n; b++) s.off[b * 4] = 1; s.lastDelta.assign(n, 0); return; }
	if (readLetterbox()) { s.raw.assign(poses, poses + n * 10); s.out.assign(poses, poses + n * 10); for (int b = 0; b < n; b++) { float* o = &s.off[b * 4]; o[0] = 1; o[1] = o[2] = o[3] = 0; } return; }   // cutscene cuts stay cuts
	if (!(dt > 0) || dt > 0.25f) dt = 0.016f;
	const float k = 1 - expf(-dt / max(0.01f, anim.blend * 0.35f)), thr = anim.threshold * 3.14159f / 180;
	bool touched = false;
	for (int b = 1; b < n; b++) {
		float* q = poses + b * 10; float* prev = &s.out[b * 10]; float* raw = &s.raw[b * 10]; float* o = &s.off[b * 4];
		const float d = qangle(q, raw);   // how far the ANIMATION moved this bone since the last update
		memcpy(raw, q, 40);
		if (d > thr && d > 3 * s.lastDelta[b] + 0.05f) {
			// jump: offset = prevOut * conj(new), so offset * new = prevOut
			const float c[4] = { q[0], -q[1], -q[2], -q[3] }; qmul(prev, c, o); qnorm(o);
		}
		s.lastDelta[b] = d;
		if (fabsf(o[0]) < 0.99999f) {
			qslerpIdentity(o, k);
			float r[4]; qmul(o, q, r); qnorm(r); memcpy(q, r, 16); touched = true;
		}
		memcpy(prev, q, 40);
	}
	memcpy(&s.out[0], poses, 40);
	if (touched) ((MarkBones_t)0x00527B30)(inst, -1);
}
// ---- enemy / NPC life (no eyelid or eye bones on BR1 enemies, so no blinking): breathing on Spine2 and small idle
// head movements (look around, settle) on Head, added on top of the animation. Only while the engine itself animates
// the bone (an unchanged pose = corpse / frozen object: left alone).
struct NpcBone { int idx = -1; float base[10], last[10]; bool have = false; };
struct NpcState { void* model = nullptr; NpcBone head, spine; float ph = 0, yaw = 0, pitch = 0, tyaw = 0, tpitch = 0; double next = 0; };
static std::unordered_map<void*, NpcState> g_npc;
static void npcLife(void* ch, float dt)
{
	if (!npc.on) return;
	BYTE* inst = (BYTE*)ch + 0x348;
	void* model = ((GetModel_t)0x005269b0)(inst); if (!model) return;
	float* poses = *(float**)(inst + 0x70); const int n = *(int*)(inst + 0x1CC); if (!poses || n < 8 || n > 256) return;
	if (g_npc.size() > 300) g_npc.clear();
	NpcState& s = g_npc[ch];
	if (s.model != model) {
		s = NpcState(); s.model = model;
		s.head.idx = ((BoneByName_t)0x00525c50)(model, "bip01 head", 0); s.spine.idx = ((BoneByName_t)0x00525c50)(model, "bip01 spine2", 0);
		if (s.head.idx >= n) s.head.idx = -1; if (s.spine.idx >= n) s.spine.idx = -1;
		s.ph = frand() * 6.28f; s.next = nowSec() + frand() * 2;
	}
	if (s.head.idx < 0 && s.spine.idx < 0) return;
	if (!(dt > 0) || dt > 0.1f) dt = 0.016f;
	const double t = nowSec();
	if (t >= s.next) {   // a new place to look: often back to straight ahead
		const bool centre = frand() < 0.4f;
		s.tyaw = centre ? 0 : (frand() * 2 - 1) * npc.look; s.tpitch = centre ? 0 : (frand() * 2 - 1) * npc.look * 0.4f;
		s.next = t + 1.2 + frand() * 2.8;
	}
	const float k = 1 - expf(-dt / 0.35f); s.yaw += (s.tyaw - s.yaw) * k; s.pitch += (s.tpitch - s.pitch) * k;
	s.ph += dt * 0.27f * 6.2831853f;
	NpcBone* bones[2] = { &s.head, &s.spine };
	for (int i = 0; i < 2; i++) {
		NpcBone& b = *bones[i]; if (b.idx < 0) continue;
		float* pose = poses + b.idx * 10;
		const bool animated = !b.have || memcmp(pose, b.last, sizeof b.last) != 0;
		if (!animated) continue;                       // the engine did not move it: corpse / frozen, leave it
		memcpy(b.base, pose, sizeof b.base); b.have = true;
		float p[10]; memcpy(p, b.base, sizeof p); float q[4], r[4];
		if (i == 0) { float qy[4], qx[4]; qaxis(0, 1, 0, s.yaw * 3.14159f / 180, qy); qaxis(1, 0, 0, s.pitch * 3.14159f / 180, qx); qmul(qy, qx, q); }
		else { float sn = sinf(s.ph); sn = sn > 0 ? sn : sn * 0.7f; qaxis(1, 0, 0, 0.011f * npc.breath * sn, q); }
		qmul(b.base, q, r); memcpy(p, r, 16);
		((SetBone_t)0x005284c0)(inst, b.idx, p);
		memcpy(b.last, pose, sizeof b.last);
	}
}
static float g_rage = 0; static double g_faceLast = 0, g_breathPh = 0;
static void __fastcall hk_CharUpdate(void* ch, void* edx, float dt)
{
	o_CharUpdate(ch, edx, dt);
	__try { smoothPose(ch, dt); } __except (EXCEPTION_EXECUTE_HANDLER) { anim.on = 0; logf("animation smoothing: exception, off\n"); }
	if (ch != *(void**)0x01c4aecc) { __try { npcLife(ch, dt); } __except (EXCEPTION_EXECUTE_HANDLER) { npc.on = 0; logf("enemy life: exception, off\n"); } return; }
	if (!(face.blink || face.eyes || face.expressions || face.breathing)) return;
	__try {
		if (ch != *(void**)0x01c4aecc) return; // the player (Rayne)
		BYTE* inst = (BYTE*)ch + 0x348;
		void* model = ((GetModel_t)0x005269b0)(inst);
		if (!model) return;
		if (model != g_faceModel) {
			g_faceModel = model;
			for (auto& d : g_drv) { d.idx = ((BoneByName_t)0x00525c50)(model, d.name, 0); d.have = false; logf("face: %s -> bone %d\n", d.name, d.idx); }
		}
		float* poses = *(float**)(inst + 0x70);
		if (!poses) return;
		{	static float prev[7 * 10]; static int frames = 0, changed = 0; static double t0 = 0;
			const double tn = nowSec(); if (t0 == 0) t0 = tn;
			frames++; if (memcmp(prev, poses, sizeof prev) != 0) { changed++; memcpy(prev, poses, sizeof prev); }
			if (tn - t0 > 10) { static int nl = 0; if (nl < 12) { nl++; logf("animation: %d updates, pose changed in %d (%.0f%%) over %.1f s\n", frames, changed, 100.0 * changed / max(1, frames), tn - t0); } frames = changed = 0; t0 = tn; }
		}
		double t = nowSec(); float fdt = (float)(t - g_faceLast); g_faceLast = t; if (fdt > 0.1f || fdt < 0) fdt = 0.1f;
		g_rage += ((g_viewMode == 4 ? 1.f : 0.f) - g_rage) * (1 - expf(-fdt / 0.25f));
		const bool cut = readLetterbox() != 0;
		updateGaze(t, fdt, face.eyeRange * (cut ? 0.5f : 1.f) * 3.14159f / 180);
		const float ex = face.expressions ? g_rage : 0;
		for (int b = 0; b < B_COUNT; b++) {
			Driven& d = g_drv[b];
			if (d.idx < 0) continue;
			float* pose = poses + d.idx * 10;
			if (!d.have || memcmp(pose, d.last, sizeof d.last) != 0) { memcpy(d.base, pose, sizeof d.base); d.have = true; }
			float p[10]; memcpy(p, d.base, sizeof p);
			bool touch = false;
			switch (b) {
			case B_LIDS: if (face.blink) {
				float a = blinkAmount(t); a = a + (1 - a) * 0.3f * ex;       // blood rage: narrowed eyes
				p[8] -= face.dist * a; p[9] -= face.dist * 0.24f * a; touch = true; } break;
			case B_EYE_L: case B_EYE_R: if (face.eyes) {
				float qy[4], qx[4]; qaxis(0, 1, 0, g_gaze[0], qy); qaxis(1, 0, 0, g_gaze[1], qx); qmul(qy, qx, p); touch = true; } break;
			case B_BROW_L: case B_BROW_R: if (ex > 0.001f) {
				float in = d.base[7] > 0 ? -1.f : 1.f;  // move toward the centre line, whichever side the brow is on
				p[7] += in * 0.005f * ex; p[8] -= 0.009f * ex; p[9] += 0.002f * ex; touch = true; } break;
			case B_ULIP: if (ex > 0.001f) { p[8] += 0.006f * ex; touch = true; } break;   // bared teeth
			case B_LLIP: if (ex > 0.001f) { p[8] -= 0.003f * ex; touch = true; } break;
			case B_CORNER: if (ex > 0.001f) { p[9] -= 0.004f * ex; p[8] -= 0.001f * ex; touch = true; } break;
			case B_SPINE: if (face.breathing) {
				const float rate = 0.24f + 0.2f * g_rage, amp = (0.010f + 0.006f * g_rage) * face.breath; // radians
				g_breathPh += fdt * rate * 6.2831853;
				float s = (float)sin(g_breathPh); s = s > 0 ? s : s * 0.7f;    // inhale a little deeper than exhale
				float q[4], r[4]; qaxis(1, 0, 0, amp * s, q); qmul(d.base, q, r); memcpy(p, r, sizeof r); touch = true; } break;
			}
			if (touch) ((SetBone_t)0x005284c0)(inst, d.idx, p);
			memcpy(d.last, pose, sizeof d.last);
		}
	} __except (EXCEPTION_EXECUTE_HANDLER) { face.blink = face.eyes = face.expressions = face.breathing = 0; logf("face: exception, disabled\n"); }
}
static void installFace()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	char t[8]; if (!GetPrivateProfileStringA("face", "blink", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[face]\n; Rayne blinks (1/0); how far the upper lid slides down (game units ~ feet); seconds between blinks\n"
			"blink=1\nblinkDistance=0.034\nblinkMinGap=2.5\nblinkMaxGap=6.0\n", f); fclose(f); }
	}
	if (!GetPrivateProfileStringA("face", "eyes", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("; eye glances and how far (degrees); blood rage expression (squint, brows, bared teeth); breathing and its strength\n"
			"eyes=1\neyeRange=12\nexpressions=1\nbreathing=1\nbreathAmount=1.0\n", f); fclose(f); }
	}
	auto fl = [&](const char* k, float d) { char ds[32], b[64]; sprintf_s(ds, "%g", d); GetPrivateProfileStringA("face", k, ds, b, sizeof b, ini); return (float)atof(b); };
	face.blink = GetPrivateProfileIntA("face", "blink", 1, ini);
	face.dist = fl("blinkDistance", 0.034f);
	face.minGap = fl("blinkMinGap", 2.5f); face.maxGap = fl("blinkMaxGap", 6.0f); if (face.maxGap < face.minGap) face.maxGap = face.minGap;
	face.eyes = GetPrivateProfileIntA("face", "eyes", 1, ini); face.eyeRange = fl("eyeRange", 12);
	face.expressions = GetPrivateProfileIntA("face", "expressions", 1, ini);
	face.breathing = GetPrivateProfileIntA("face", "breathing", 1, ini); face.breath = fl("breathAmount", 1.0f);
	srand(GetTickCount()); g_blinkNext = nowSec() + 2; g_faceLast = nowSec();
	if (!(face.blink || face.eyes || face.expressions || face.breathing)) return;
	static const BYTE expect[6] = { 0x55, 0x8b, 0xec, 0x56, 0x8b, 0xf1 };
	if (memcmp((void*)0x00430820, expect, 6) != 0) { logf("face: character update not recognised\n"); return; }
	if (MH_CreateHook((void*)0x00430820, (void*)&hk_CharUpdate, (void**)&o_CharUpdate) == MH_OK && MH_EnableHook((void*)0x00430820) == MH_OK) logf("face: installed\n");
	else logf("face: hook FAILED\n");
}

// ---- dynamic lights: the engine keeps at most 10 per frame (0x51A050 addLight(pos, radius, colour, b, castShadows),
// first come first served, slots of 0x2E0 bytes from 0x1F63520, count at 0x1F634FC). With every level lamp emitting
// light (world_lights.js) more than 10 can be visible: when the list is full, a lamp nearer to Rayne (relative to its
// radius) replaces the farthest one, so the lights around her are the ones that are kept.
typedef void(__stdcall* AddLight_t)(float* pos, float radius, DWORD colour, int b4, int b5);
typedef int(__thiscall* LightVisible_t)(void* portal, float* pos);
static AddLight_t o_AddLight = nullptr;
static void __stdcall hk_AddLight(float* pos, float radius, DWORD colour, int b4, int b5)
{
	int& count = *(int*)0x01f634fc;
	if (count < 10) { o_AddLight(pos, radius, colour, b4, b5); return; }
	__try {
		if (!(radius >= *(float*)0x005bc7a4)) return;
		BYTE* pl = *(BYTE**)0x01c4aecc; if (!pl) return;
		const float* me = (float*)(pl + 0x24);
		float ws = -1e30f; int worst = -1;
		for (int i = 0; i < 10; i++) {
			BYTE* s = (BYTE*)0x01f63520 + i * 0x2e0; const float* p = (float*)s;
			float dx = p[0] - me[0], dy = p[1] - me[1], dz = p[2] - me[2], sc = sqrtf(dx * dx + dy * dy + dz * dz) - *(float*)(s + 0x1c);
			if (sc > ws) { ws = sc; worst = i; }
		}
		float dx = pos[0] - me[0], dy = pos[1] - me[1], dz = pos[2] - me[2];
		if (worst < 0 || sqrtf(dx * dx + dy * dy + dz * dz) - radius >= ws) return;
		if (!((LightVisible_t)0x004f9490)(*(void**)0x00631588, pos)) return;
		BYTE* s = (BYTE*)0x01f63520 + worst * 0x2e0;
		((float*)s)[0] = pos[0]; ((float*)s)[1] = pos[1]; ((float*)s)[2] = pos[2];
		*(int*)(s + 0x24) = 0; *(int*)(s + 0x28) = 1; *(float*)(s + 0x1c) = radius; *(DWORD*)(s + 0xbc) = colour;
		*(BYTE*)(0x01e4bdac + worst) = (BYTE)b4; *(BYTE*)(0x01f63380 + worst) = (BYTE)b5;
	} __except (EXCEPTION_EXECUTE_HANDLER) {}
}
// ---- stable light choice per character (shadow / light flicker). For every character the engine builds a list of the
// lights that reach it (0x516A40, esi = light slot, edi = character, one stack arg; entry = 16 bytes at 0x1F62300:
// +0 distance, +4 score = (radius - distance) / radius, +8 light, +12 arg byte; count at 0x1F634F8) and sorts it by
// score; the top light lights the character and casts its shadow. Two lamps with nearly the same score swapped places
// from frame to frame -> the shadow jumped between them. The light that won last time for this character gets a bonus.
typedef void(__cdecl* LightCand_t)(int);
static LightCand_t o_LightCand = nullptr;
static std::unordered_map<uint64_t, void*> g_lightWinner;
static void* g_candChar = nullptr; static int g_candArg = 0, g_candCount = 0; static float g_lightBias = 0.25f;
static void __cdecl lightCandAfter(void* light, void* ch, int arg)
{
	__try {
		const int count = *(int*)0x01F634F8;
		if (ch != g_candChar || arg != g_candArg) {   // a new list: the previous one (still in memory) is complete -> remember its winner
			if (g_candChar && g_candCount > 0) {
				float best = -1e30f; void* win = nullptr;
				for (int i = 0; i < g_candCount && i < 256; i++) { const BYTE* e = (const BYTE*)0x01F62300 + i * 16; const float sc = *(const float*)(e + 4); if (sc > best) { best = sc; win = *(void* const*)(e + 8); } }
				if (g_lightWinner.size() > 2000) g_lightWinner.clear();
				g_lightWinner[((uint64_t)(uintptr_t)g_candChar << 8) ^ (uint64_t)g_candArg] = win;
			}
			g_candChar = ch; g_candArg = arg;
		}
		g_candCount = count;
		if (count <= 0) return;
		BYTE* e = (BYTE*)0x01F62300 + (count - 1) * 16;
		if (*(void**)(e + 8) != light) return;   // nothing added by this call
		auto it = g_lightWinner.find(((uint64_t)(uintptr_t)ch << 8) ^ (uint64_t)arg);
		if (it != g_lightWinner.end() && it->second == light) *(float*)(e + 4) += g_lightBias;   // last time's winner keeps the lead
	} __except (EXCEPTION_EXECUTE_HANDLER) {}
}
__declspec(naked) static void hk_LightCand()
{
	__asm {
		push dword ptr [esp + 4]
		call o_LightCand
		add esp, 4
		pushad
		movsx eax, byte ptr [esp + 32 + 4]   // the stack arg (low byte, like the engine stores it)
		push eax
		push edi
		push esi
		call lightCandAfter
		add esp, 12
		popad
		ret
	}
}
static void installLights()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%senhance.ini", g_dir);
	char t[8]; if (!GetPrivateProfileStringA("lights", "nearest", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("\n[lights]\n; when more than the engine's 10 dynamic lights are visible, keep the ones nearest to Rayne (1/0)\nnearest=1\n", f); fclose(f); }
	}
	// swamp ground fog: PORTAL.CPP gives LA_SWAMP 2000 volumetric fog sprites (the church gets the engine maximum, 4000)
	if (!GetPrivateProfileStringA("lights", "swampFogSprites", "", t, sizeof t, ini)) {
		FILE* f = nullptr; fopen_s(&f, ini, "a");
		if (f) { fputs("; volumetric ground-fog sprites in the swamp level (original 2000, engine maximum 4000)\nswampFogSprites=4000\n", f); fclose(f); }
	}
	{
		int n = GetPrivateProfileIntA("lights", "swampFogSprites", 4000, ini); n = n < 0 ? 2000 : n > 4000 ? 4000 : n;
		BYTE* p = (BYTE*)0x004fbce5; static const BYTE ex[10] = { 0xc7, 0x86, 0x18, 0x2e, 0x01, 0x00, 0xd0, 0x07, 0x00, 0x00 };
		if (memcmp(p, ex, 10) == 0) { DWORD old; VirtualProtect(p, 10, PAGE_EXECUTE_READWRITE, &old); *(int*)(p + 6) = n; VirtualProtect(p, 10, old, &old); logf("fog: swamp volumetric fog sprites %d\n", n); }
		else logf("fog: swamp fog code not recognised\n");
	}
	{	// stable light choice (no shadow / light flicker between two similar lamps)
		if (!GetPrivateProfileStringA("lights", "stableChoice", "", t, sizeof t, ini)) WritePrivateProfileStringA("lights", "stableChoice", "0.25", ini);
		char b[32]; GetPrivateProfileStringA("lights", "stableChoice", "0.25", b, sizeof b, ini); g_lightBias = (float)atof(b);
		static const BYTE ex[9] = { 0x55, 0x8b, 0xec, 0x83, 0xec, 0x1c, 0x81, 0x3d, 0xf8 };
		if (g_lightBias > 0 && memcmp((void*)0x00516a40, ex, 9) == 0 && MH_CreateHook((void*)0x00516a40, (void*)&hk_LightCand, (void**)&o_LightCand) == MH_OK && MH_EnableHook((void*)0x00516a40) == MH_OK) logf("lights: stable light choice installed (bonus %.2f)\n", g_lightBias);
		else logf("lights: stable light choice not installed\n");
	}
	if (!GetPrivateProfileIntA("lights", "nearest", 1, ini)) return;
	static const BYTE expect[10] = { 0x55, 0x8b, 0xec, 0x83, 0x3d, 0xfc, 0x34, 0xf6, 0x01, 0x0a };
	if (memcmp((void*)0x0051a050, expect, 10) != 0) { logf("lights: addLight not recognised\n"); return; }
	if (MH_CreateHook((void*)0x0051a050, (void*)&hk_AddLight, (void**)&o_AddLight) == MH_OK && MH_EnableHook((void*)0x0051a050) == MH_OK) logf("lights: nearest-light selection installed\n");
	else logf("lights: hook FAILED\n");
}

// The engine's release helpers (0x401060 / 0x401080) Release a D3D object and hit int3 if it is still referenced.
// Log which object and from where, then step over the int3 (the object just stays alive) instead of crashing.
static LONG CALLBACK releaseTrap(EXCEPTION_POINTERS* e)
{
	if (e->ExceptionRecord->ExceptionCode != EXCEPTION_BREAKPOINT) return EXCEPTION_CONTINUE_SEARCH;
	const DWORD ip = e->ContextRecord->Eip;
	if (ip != 0x401072 && ip != 0x401092) return EXCEPTION_CONTINUE_SEARCH;
	static int n = 0;
	if (n < 30) {
		n++;
		__try {
			const DWORD ebp = e->ContextRecord->Ebp; void* obj = *(void**)(ebp + 8);
			const DWORD ret1 = *(DWORD*)(ebp + 4), ebp2 = *(DWORD*)ebp, ret2 = ebp2 ? *(DWORD*)(ebp2 + 4) : 0;
			const bool packed = g_packed.count((IDirect3DTexture9*)obj) != 0;
			logf("RELEASE CHECK: object %p still has %u references (called from %08X <- %08X)%s\n", obj, (unsigned)e->ContextRecord->Eax, ret1, ret2, packed ? " [compressed texture]" : "");
		} __except (EXCEPTION_EXECUTE_HANDLER) {}
	}
	e->ContextRecord->Eip = ip + 1;   // skip the int3
	return EXCEPTION_CONTINUE_EXECUTION;
}
static void init()
{
	AddVectoredExceptionHandler(1, releaseTrap);
	std::set_terminate([] { logf("FATAL: C++ terminate inside enhance.asi\n"); logMemory("at terminate"); abort(); });
	char lp[MAX_PATH]; sprintf_s(lp, "%senhance.log", g_dir); g_log = _fsopen(lp, "w", _SH_DENYNO);
	loadCfg();
	MH_Initialize(); // fine if freecam.asi already initialized it (MinHook is per module)
	{ LARGE_INTEGER f, c; QueryPerformanceFrequency(&f); QueryPerformanceCounter(&c); g_freq = (double)f.QuadPart; g_t0 = c.QuadPart / g_freq; }
	if (MH_CreateHook((void*)0x00470c40, (void*)&hk_ViewMode, (void**)&o_ViewMode) == MH_OK && MH_EnableHook((void*)0x00470c40) == MH_OK) logf("view mode hook installed (blood rage / aura detection)\n");
	else logf("view mode hook FAILED\n");
	loadFxCfg();
	patchFps();
	installFace();
	installLights();
	// the d3d9.dll the game's D3D8 wrapper will load (game folder first = ReShade, else system)
	char gd[MAX_PATH]; GetModuleFileNameA(nullptr, gd, MAX_PATH); char* s = strrchr(gd, '\\'); if (s) s[1] = 0;
	std::string local = std::string(gd) + "d3d9.dll";
	HMODULE m = LoadLibraryA(GetFileAttributesA(local.c_str()) != INVALID_FILE_ATTRIBUTES ? local.c_str() : "d3d9.dll");
	void* fn = m ? (void*)GetProcAddress(m, "Direct3DCreate9") : nullptr;
	if (fn && MH_CreateHook(fn, (void*)&hk_Direct3DCreate9, (void**)&o_Direct3DCreate9) == MH_OK && MH_EnableHook(fn) == MH_OK)
		logf("hooked Direct3DCreate9 in %s\n", local.c_str());
	else logf("FAILED to hook Direct3DCreate9\n");
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID)
{
	if (reason == DLL_PROCESS_ATTACH) {
		DisableThreadLibraryCalls(h);
		GetModuleFileNameA(h, g_dir, MAX_PATH); char* s = strrchr(g_dir, '\\'); if (s) s[1] = 0;
		init();
	}
	return TRUE;
}
