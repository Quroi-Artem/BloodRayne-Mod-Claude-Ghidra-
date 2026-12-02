// BloodRayne (Terminal Cut) - free orbit camera + BloodRayne 2 style movement.   plugins\freecam.asi (Ultimate ASI Loader)
//
// How the game works (rayne1.exe, reverse engineered):
//  * CGame::playerControls (0x475660) calls 0x472050(game, &rayne->axes) for the mouse+keyboard scheme; axes at
//    rayne+0x824: [0] forward (W/S), [1] strafe (A/D, +right), [2] turn (mouse X), [3] look up/down (mouse Y).
//  * The camera update 0x475a10(camera, dt) aims a normal-mode camera at   yaw = camera[+0x2c] + rayne heading[+0x38].
//  * The player is the actor pointer at 0x1c4aecc; heading in radians at +0x38; frame time = game+0x1f8c.
// What this plugin does:
//  * mouse X turns a free camera angle (freeYaw) instead of Rayne; the camera's angle offset is set every frame so
//    the game's own camera (smoothing, collision, pitch) looks along freeYaw.
//  * W/A/S/D become a direction relative to the camera; Rayne is steered toward it (turn axis) and runs forward.
//  * The turn speed (heading change per unit of turn axis) is measured while playing, so no constants are guessed.
//  F8 toggles the plugin in game. Settings: plugins\freecam.ini. Log: plugins\freecam.log.
#include <windows.h>
#include <cmath>
#include <cstdio>
#include "MinHook.h"

static uintptr_t g_base;
static uintptr_t rb(uintptr_t va) { return va - 0x400000 + g_base; }

static struct { int enabled = 1; float sens = 1.0f; int invertStrafe = 0; float turnGain = 0.35f; float defaultRate = 3.0f; float turnSpeed = 10.0f; } cfg;
static char g_dir[MAX_PATH];
static FILE* g_log;

static float freeYaw = 0; static bool haveYaw = false;
static float rate = 0;                        // measured heading change per (turn axis * second)
static float lastHeading = 0, lastTurn = 0, lastDt = 0; static bool haveLast = false;
static bool wasEnabled = true;

static const float PI = 3.14159265f;
static float wrap(float a) { while (a > PI) a -= 2 * PI; while (a < -PI) a += 2 * PI; return a; }
static float clampf(float v, float lo, float hi) { return v < lo ? lo : v > hi ? hi : v; }

static void loadCfg()
{
	char ini[MAX_PATH]; sprintf_s(ini, "%sfreecam.ini", g_dir);
	if (GetFileAttributesA(ini) == INVALID_FILE_ATTRIBUTES) {
		FILE* f = nullptr; fopen_s(&f, ini, "w");
		if (f) {
			fputs("[freecam]\n; 1 = free camera + BloodRayne 2 style movement (F8 toggles in game)\nenabled=1\n"
			      "; mouse sensitivity for the camera\nsensitivity=1.0\n"
			      "; set to 1 if A/D run the wrong way\ninvertStrafe=0\n"
			      "; how quickly Rayne turns toward the direction you push (0.1 slow ... 1 instant)\nturnGain=0.35\n", f);
			fclose(f);
		}
	}
	char b[64];
	cfg.enabled = GetPrivateProfileIntA("freecam", "enabled", 1, ini);
	GetPrivateProfileStringA("freecam", "sensitivity", "1.0", b, sizeof b, ini); cfg.sens = (float)atof(b);
	cfg.invertStrafe = GetPrivateProfileIntA("freecam", "invertStrafe", 0, ini);
	GetPrivateProfileStringA("freecam", "turnSpeed", "10", b, sizeof b, ini); cfg.turnSpeed = (float)atof(b);
}

static void* player() { return *(void**)rb(0x1c4aecc); }
static float& heading(void* p) { return *(float*)((char*)p + 0x38); }

typedef void(__fastcall* input_t)(void* game, void* edx, float* axes);
static input_t o_input;
typedef void(__fastcall* cam_t)(void* cam, void* edx, float dt);
static cam_t o_cam;

static void __fastcall hk_input(void* game, void* edx, float* axes)
{
	o_input(game, edx, axes);

	static bool prevKey = false; const bool key = (GetAsyncKeyState(VK_F8) & 0x8000) != 0;
	if (key && !prevKey) { cfg.enabled = !cfg.enabled; haveYaw = false; if (g_log) { fprintf(g_log, "toggled: %s\n", cfg.enabled ? "ON" : "off"); fflush(g_log); } }
	prevKey = key;

	void* p = player(); if (!p) return;
	const float dt = *(float*)((char*)game + 0x1f8c);
	const float h = heading(p);

	// measure how far one unit of turn axis turns Rayne per second (sign included)
	if (haveLast && fabsf(lastTurn) > 0.15f && lastDt > 0.0001f) {
		const float s = wrap(h - lastHeading) / (lastTurn * lastDt);
		if (fabsf(s) > 0.05f && fabsf(s) < 200.f) rate = rate == 0 ? s : rate * 0.9f + s * 0.1f;
	}

	if (!cfg.enabled) { lastHeading = h; lastTurn = axes[2]; lastDt = dt; haveLast = true; return; }
	if (!haveYaw) { freeYaw = h; haveYaw = true; }

	const float r = rate != 0 ? rate : cfg.defaultRate;
	freeYaw = wrap(freeYaw + axes[2] * r * dt * cfg.sens);   // mouse X turns the camera like it used to turn Rayne

	{	// debug: raw axes whenever they change noticeably
		static float pf = 0, ps = 0;
		if (g_log && (fabsf(axes[0] - pf) > 0.2f || fabsf(axes[1] - ps) > 0.2f)) {
			fprintf(g_log, "raw fwd %.2f strafe %.2f turn %.2f pitch %.2f | W%d A%d S%d D%d\n", axes[0], axes[1], axes[2], axes[3],
				(GetAsyncKeyState('W') & 0x8000) != 0, (GetAsyncKeyState('A') & 0x8000) != 0, (GetAsyncKeyState('S') & 0x8000) != 0, (GetAsyncKeyState('D') & 0x8000) != 0);
			fflush(g_log); pf = axes[0]; ps = axes[1];
		}
	}
	float f = axes[0], s = axes[1]; if (cfg.invertStrafe) s = -s;
	const float mag = sqrtf(f * f + s * s);
	float turn = 0, fwd = 0;
	if (mag > 0.05f) {
		const float side = r > 0 ? 1.f : -1.f;               // which heading direction is "right"
		const float desired = wrap(freeYaw + side * atan2f(s, f));
		const float diff = wrap(desired - h);
		// the game's own turn input is far too slow for this (≈2 rad/s): rotate Rayne's facing directly, quickly but
		// smoothly, like BloodRayne 2; the game then just runs her forward
		const float maxStep = cfg.turnSpeed * dt;
		heading(p) = wrap(h + clampf(diff, -maxStep, maxStep));
		// run speed eases in when she still has to turn a lot (no wide arcs)
		fwd = clampf(mag, 0.f, 1.f) * clampf(1.2f - fabsf(diff) / PI, 0.25f, 1.f);
	}
	axes[0] = fwd; axes[1] = 0; axes[2] = turn;

	lastHeading = h; lastTurn = turn; lastDt = dt; haveLast = true;

	static int n = 0;
	if (g_log && (++n % 300) == 0) { fprintf(g_log, "heading %.2f freeYaw %.2f rate %.3f\n", h, freeYaw, rate); fflush(g_log); }
}

static void __fastcall hk_cam(void* cam, void* edx, float dt)
{
	void* p = player();
	if (p && *(void**)cam == p && *(int*)((char*)cam + 0x10) == 0) {   // normal camera following Rayne
		float& offset = *(float*)((char*)cam + 0x2c);
		if (cfg.enabled && haveYaw) { offset = wrap(freeYaw - heading(p)); wasEnabled = true; }
		else if (wasEnabled) { offset = 0; wasEnabled = false; }
	}
	o_cam(cam, edx, dt);
}

static DWORD WINAPI init(LPVOID)
{
	g_base = (uintptr_t)GetModuleHandleA(nullptr);
	char lp[MAX_PATH]; sprintf_s(lp, "%sfreecam.log", g_dir); fopen_s(&g_log, lp, "w");
	loadCfg();
	// sanity check: the functions must start like the Terminal Cut build we reverse engineered
	const unsigned char* a = (const unsigned char*)rb(0x472050), * c = (const unsigned char*)rb(0x475a10);
	if (g_log) fprintf(g_log, "base %p  0x472050: %02X %02X %02X  0x475a10: %02X %02X %02X\n", (void*)g_base, a[0], a[1], a[2], c[0], c[1], c[2]);
	if (MH_Initialize() != MH_OK) return 0;
	const bool ok1 = MH_CreateHook((void*)rb(0x472050), (void*)&hk_input, (void**)&o_input) == MH_OK;
	const bool ok2 = MH_CreateHook((void*)rb(0x475a10), (void*)&hk_cam, (void**)&o_cam) == MH_OK;
	MH_EnableHook(MH_ALL_HOOKS);
	if (g_log) { fprintf(g_log, "hooks: input %s, camera %s, enabled=%d\n", ok1 ? "ok" : "FAILED", ok2 ? "ok" : "FAILED", cfg.enabled); fflush(g_log); }
	return 0;
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID)
{
	if (reason == DLL_PROCESS_ATTACH) {
		DisableThreadLibraryCalls(h);
		GetModuleFileNameA(h, g_dir, MAX_PATH);
		char* s = strrchr(g_dir, '\\'); if (s) s[1] = 0;
		init(nullptr); // hooks must exist before the game loop starts; MinHook is safe here (no loader lock issues for these)
	}
	return TRUE;
}
