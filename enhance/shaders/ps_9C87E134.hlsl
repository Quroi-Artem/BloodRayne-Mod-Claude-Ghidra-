// pbmpcube.ps (bump-mapped cube-map reflection): proper normalised reflection + Fresnel (more mirror at grazing angles)
// t1..t3 = rows of the tangent->world matrix, their .w = eye vector (texm3x3vspec convention)
#include "common.hlsli"
samplerCUBE sc3 : register(s3);
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 t2 : TEXCOORD2, float4 t3 : TEXCOORD3, float4 v0 : COLOR0) : COLOR
{
    float3 n = tex2D(s0, t0.xy).rgb * 2 - 1;
    float3 N = normalize(float3(dot(t1.xyz, n), dot(t2.xyz, n), dot(t3.xyz, n)));
    float3 E = normalize(float3(t1.w, t2.w, t3.w));
    float3 R = 2 * dot(N, E) * N - E;
    float fres = 0.25 + 0.75 * pow(1 - saturate(dot(N, E)), 5);
    return float4(texCUBE(sc3, R).rgb * v0.rgb * (0.6 + 0.8 * fres), v0.a);
}
