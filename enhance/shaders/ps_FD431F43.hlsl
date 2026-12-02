// bumpspec.ps with gloss-driven highlight. Tight highlights for glossy parts, and dull parts fall off as gloss^2
// (a broad, even sheen over everything is what reads as "plastic"): same peak energy for shiny leather/metal,
// much less haze on cloth, skin and worn surfaces.
#include "common.hlsli"
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 v0 : COLOR0, float4 v1 : COLOR1) : COLOR
{
    float3 N = unpackN(tex2D(s0, t0.xy).rgb), H = unpackN(v0.rgb);
    float4 gloss = tex2D(s1, t1.xy);
    float g = dot(gloss.rgb, float3(0.3, 0.59, 0.11));
    float e = lerp(18, 72, saturate(g * 1.6));
    float s = pow(saturate(dot(N, H)), e) * (e + 8) / 32 * saturate(g * 2.2);
    return float4(s * gloss.rgb * v1.rgb, v0.a * gloss.a * v1.a);
}
