// water surface with the reflection texture (vs 803B1C15): vertex colour + projective reflection coords,
// plus the surface position in TEXCOORD4 for world-anchored ripples
#include "x_world.hlsli"
struct VSIN { float4 p : POSITION0; float4 col : COLOR0; };
struct VSOUT { float4 pos : POSITION; float fog : FOG; float4 d0 : COLOR0; float4 t0 : TEXCOORD0; float4 t1 : TEXCOORD1; float4 t4 : TEXCOORD4; };
VSOUT main(VSIN I)
{
    VSOUT O;
    O.pos = project(I.p); O.fog = fogOf(I.p); O.d0 = I.col;
    float4 r = float4(dot(I.p, c[15]), dot(I.p, c[16]), dot(I.p, c[17]), dot(I.p, c[18]));
    O.t0 = r; O.t1 = r; O.t4 = float4(I.p.xyz, O.pos.w);
    return O;
}
