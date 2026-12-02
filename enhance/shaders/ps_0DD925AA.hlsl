// plmbs.ps (lightmapped bump + specular) with gloss-driven highlight
#include "common.hlsli"
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 t2 : TEXCOORD2, float4 t3 : TEXCOORD3, float4 v0 : COLOR0) : COLOR
{
    float3 N = unpackN(tex2D(s0, t0.xy).rgb), H = unpackN(v0.rgb);
    float4 gloss = tex2D(s1, t1.xy), base = tex2D(s2, t2.xy), lm = tex2D(s3, t3.xy);
    float g = dot(gloss.rgb, float3(0.3, 0.59, 0.11));
    float e = lerp(6, 40, g);
    float s = pow(saturate(dot(N, H)), e) * (e + 4) / 12 * v0.a;
    float4 r = base * lm;
    r.rgb += s * lm.rgb * gloss.rgb;
    return r;
}
