// Shared bits of the world vertex shaders (re-implementations of the 2002 vs.1.1 shaders + additions).
// Constants follow the engine: c0..c3 object->clip (rows), c4/c20/c22 + c8/c21/c23 + c24 + c7 = 3 directional
// lights for lit geometry, c5 = (0, 1, 0.5, alpha), c6 = (fog start, 1 / fog range), c15..c18 = projector matrix.
// Added by enhance.asi: c100 = (time s, wind amplitude, wind mode 1 = rooted at v=1 (grass) / 2 = rooted at v=0
// (hanging moss), 0).
float4 c[101] : register(c0);
float4 project(float4 p) { return float4(dot(p, c[0]), dot(p, c[1]), dot(p, c[2]), dot(p, c[3])); }
float fogOf(float4 p) { return c[5].y - clamp((dot(p, c[2]) - c[6].x) * c[6].y, c[5].x, c[5].y); }
float4 litColour(float3 n)
{
    float4 r2 = max(float4(dot(n, c[4].xyz), dot(n, c[20].xyz), dot(n, c[22].xyz), c[7].w), c[24]);
    return float4(dot(r2, c[8]), dot(r2, c[21]), dot(r2, c[23]), c[5].w);
}
// wind: tips sway, roots stay put. Weight from the texture v coordinate (the classifier in enhance.asi decided which
// end of the texture is the solid, rooted end). Object space is Y-up, units ~ 1 foot.
float3 windOffset(float3 p, float2 uv)
{
    float w = c[100].z < 1.5 ? saturate(1 - uv.y) : saturate(uv.y);
    w = w * w;
    float t = c[100].x, ph = dot(p.xz, float2(0.11, 0.07));
    float gust = 0.65 + 0.35 * sin(t * 0.23 + ph * 0.05);
    float sx = sin(t * 1.3 + ph) * 0.6 + sin(t * 2.9 + ph * 1.7) * 0.25 + sin(t * 0.41 + ph * 0.3) * 0.45;
    float sz = sin(t * 1.1 + ph * 1.3 + 1.7) * 0.5 + sin(t * 3.7 + ph * 2.1) * 0.15;
    return float3(sx, 0, sz * 0.7) * (c[100].y * w * gust);
}
