// Specular pass (ps FD431F43, gloss-driven highlight) + environment reflection for glossy props and statics.
// The engine's own prop reflection (CSimpleModel::envMap) is never enabled in this build, so the reflection is a
// night-sky environment looked up with the bump-mapped reflection vector: misty bright horizon, dark zenith, dark
// ground, Fresnel weighted (grazing angles reflect more) and scaled by the gloss map and the scene light.
// c20.x = strength. Added in the (additive) specular pass, so it only ever brightens glossy surfaces.
#include "common.hlsli"
float4 P : register(c20);
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 t2 : TEXCOORD2, float4 t3 : TEXCOORD3, float4 v0 : COLOR0, float4 v1 : COLOR1) : COLOR
{
    float3 N = unpackN(tex2D(s0, t0.xy).rgb), H = unpackN(v0.rgb);
    float4 gloss = tex2D(s1, t1.xy);
    float g = dot(gloss.rgb, float3(0.3, 0.59, 0.11));
    float e = lerp(18, 72, saturate(g * 1.6));
    float gs = saturate(g * 2.2);
    float s = pow(saturate(dot(N, H)), e) * (e + 8) / 32 * gs;
    float3 V = normalize(t2.xyz), up = normalize(t3.xyz);
    float nv = saturate(dot(N, V));
    float3 R = 2 * nv * N - V;
    float ry = dot(R, up);
    float3 horizon = float3(0.17, 0.19, 0.25), zenith = float3(0.035, 0.045, 0.08), ground = float3(0.025, 0.025, 0.03);
    float3 env = ry > 0 ? lerp(horizon, zenith, sqrt(saturate(ry))) : lerp(horizon * 0.6, ground, saturate(-ry * 4));
    float fres = 0.04 + 0.96 * pow(1 - nv, 5);
    float light = saturate(0.35 + dot(v1.rgb, float3(0.3, 0.59, 0.11)));
    float3 refl = env * gs * (0.3 + 0.7 * fres) * light * P.x;
    return float4(s * gloss.rgb * v1.rgb + refl, v0.a * gloss.a * v1.a);
}
