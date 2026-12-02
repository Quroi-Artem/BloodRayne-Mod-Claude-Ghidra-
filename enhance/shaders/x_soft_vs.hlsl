// Soft fog / light-shaft sheets 1/2: prelit see-through geometry (vs FA5AD90B, blended, no depth write) re-implemented
// 1:1, plus TEXCOORD1 = projected screen position (xy / w) and view depth (w) for the depth comparison in the pixel shader.
// c98.xy = half texel of the screen (set by enhance.asi).
#include "x_world.hlsli"
struct VSIN { float4 p : POSITION0; float4 col : COLOR0; float4 uv : TEXCOORD0; };
struct VSOUT { float4 pos : POSITION; float fog : FOG; float4 d0 : COLOR0; float4 t0 : TEXCOORD0; float4 t1 : TEXCOORD1; };
VSOUT main(VSIN I)
{
    VSOUT O;
    O.pos = project(I.p); O.fog = fogOf(I.p); O.d0 = I.col; O.t0 = I.uv;
    O.t1 = float4((O.pos.x + O.pos.w) * 0.5 + c[98].x * O.pos.w, (O.pos.w - O.pos.y) * 0.5 + c[98].y * O.pos.w, 0, O.pos.w);
    return O;
}
