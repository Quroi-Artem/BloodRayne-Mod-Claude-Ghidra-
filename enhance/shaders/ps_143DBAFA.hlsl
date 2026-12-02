// bump.ps: diffuse bump lighting.  original: (sat(N.L)*c1 + c0 + v1) * base,  alpha = v0.a * base.a
#include "common.hlsli"
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 v0 : COLOR0, float4 v1 : COLOR1) : COLOR
{
    float3 N = unpackN(tex2D(s0, t0.xy).rgb), L = unpackN(v0.rgb);
    float d = saturate(dot(N, L));
    float4 base = tex2D(s1, t1.xy);
    float3 light = saturate(d * c1.rgb + c0.rgb + v1.rgb);   // ps.1.1 clamped to 1 as well
    return float4(light * base.rgb, v0.a * base.a);
}
