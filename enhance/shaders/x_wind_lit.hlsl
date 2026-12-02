// dynamically lit props (vs 1C17E68A, B1A7DECE): position, normal, uv, 3 directional lights -> + wind sway
#include "x_world.hlsli"
struct VSIN { float4 p : POSITION0; float4 n : NORMAL; float4 uv : TEXCOORD0; };
struct VSOUT { float4 pos : POSITION; float fog : FOG; float4 d0 : COLOR0; float4 t0 : TEXCOORD0; };
VSOUT main(VSIN I)
{
    VSOUT O;
    float4 p = I.p; p.xyz += windOffset(I.p.xyz, I.uv.xy);
    O.pos = project(p); O.fog = fogOf(p); O.d0 = litColour(I.n.xyz); O.t0 = I.uv;
    return O;
}
