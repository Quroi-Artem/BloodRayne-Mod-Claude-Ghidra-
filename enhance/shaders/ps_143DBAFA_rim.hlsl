// bump.ps + modern character lighting, only paired with the replaced character vertex shader (t2 = tangent-space
// view vector). c0 = ambient, c1 = main light colour, v0 = light direction, v1 = extra (point) lights.
//  - wrapped diffuse (softer terminator), more wrap on skin
//  - warm subsurface tint along the skin's light/shadow edge
//  - cavity darkening from the normal map
//  - Fresnel rim light tinted by the scene's main light, stronger on the lit side
#include "common.hlsli"
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 t2 : TEXCOORD2, float4 v0 : COLOR0, float4 v1 : COLOR1) : COLOR
{
    float3 N = unpackN(tex2D(s0, t0.xy).rgb), L = unpackN(v0.rgb);
    float3 V = t2.xyz * rsqrt(max(dot(t2.xyz, t2.xyz), 1e-6));
    float4 base = tex2D(s1, t1.xy);
    // skin: warm, r > g > b with g about 0.55..0.9 of r (Rayne's red leather has a much lower g/r)
    float gr = base.g / max(base.r, 0.03);
    float skin = saturate((base.r - base.b) * 4) * saturate(1 - abs(gr - 0.72) * 4) * saturate(base.r * 4 - 0.4);
    float ndl = dot(N, L);
    float w = 0.2 + 0.3 * skin;
    float d = saturate((ndl + w) / (1 + w));
    float3 light = saturate(d * c1.rgb + c0.rgb + v1.rgb);
    light += saturate(1 - abs(ndl) * 2.5) * skin * c1.rgb * float3(0.22, 0.06, 0.03);
    float cav = 0.86 + 0.14 * N.z;
    float fres = pow(1 - saturate(dot(N, V)), 3);
    float3 rimCol = lerp(float3(0.30, 0.36, 0.50), c1.rgb, 0.35) * fres * (0.55 + 0.45 * saturate(ndl + 0.6)) * (0.65 - 0.4 * skin);   // gentler, and skin is not sheened
    return float4(light * base.rgb * cav + rimCol * base.rgb * 0.9 + rimCol * 0.1, v0.a * base.a);
}
