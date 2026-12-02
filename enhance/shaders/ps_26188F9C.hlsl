// specular pass with cut-out, gloss-driven highlight
#include "common.hlsli"
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 t2 : TEXCOORD2, float4 t3 : TEXCOORD3, float4 v0 : COLOR0) : COLOR
{
    clip(t3.xyz);
    float3 N = unpackN(tex2D(s0, t0.xy).rgb), H = unpackN(v0.rgb);
    float4 a = tex2D(s1, t1.xy), b = tex2D(s2, t2.xy);
    float g = dot(a.rgb, float3(0.3, 0.59, 0.11));
    float e = lerp(6, 40, g);
    float s = pow(saturate(dot(N, H)), e) * (e + 4) / 12;
    return float4(s * a.rgb * b.rgb, v0.a * a.a * b.a);
}
