// World surfaces (lightmapped, ps D4B5C60F = colour * lightmap) with micro relief from the colour texture:
// a local height estimate (luminance) gives cavity darkening (grain, mortar, cracks, plank gaps) and a soft
// top-left emboss so wood, stone and bark read as surfaces instead of flat prints. c20 = (1/width, 1/height, strength).
// The lightmap is read with a smooth cubic filter (4 bilinear taps) so baked shadows lose their texel staircase.
// c21 = (lightmap width, height, 1/width, 1/height); c21.x = 0 -> plain bilinear.
sampler s0 : register(s0); sampler s1 : register(s1);
float4 P : register(c20); float4 Q : register(c21);
// Terminal Cut lightmaps are blown up by pixel repetition (each real texel is a k x k block of the texture), so the
// filter works on the real grid: c21 = (width / k, height / k, k / width, k / height). 16 taps at real texel centres,
// cubic B-spline weights -> soft shadow edges instead of staircases.
float4 cubicLM(float2 uv)
{
    float2 tc = uv * Q.xy - 0.5, f = frac(tc); tc -= f;
    float2 f2 = f * f, f3 = f2 * f;
    float2 w0 = (-f3 + 3 * f2 - 3 * f + 1) / 6, w1 = (3 * f3 - 6 * f2 + 4) / 6, w2 = (-3 * f3 + 3 * f2 + 3 * f + 1) / 6, w3 = f3 / 6;
    float4 r = 0;
    float2 b = (tc + 0.5) * Q.zw;
    float4 wx = float4(w0.x, w1.x, w2.x, w3.x), wy = float4(w0.y, w1.y, w2.y, w3.y);
    [unroll] for (int j = 0; j < 4; j++)
    {
        float v = b.y + (j - 1) * Q.w;
        r += wy[j] * (wx.x * tex2D(s1, float2(b.x - Q.z, v)) + wx.y * tex2D(s1, float2(b.x, v)) + wx.z * tex2D(s1, float2(b.x + Q.z, v)) + wx.w * tex2D(s1, float2(b.x + 2 * Q.z, v)));
    }
    return r;
}float lum(float3 c) { return dot(c, float3(0.3, 0.59, 0.11)); }
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 v0 : COLOR0) : COLOR
{
    float2 d = P.xy * 1.5;
    float4 base = tex2D(s0, t0.xy);
    float l = lum(base.rgb);
    float lx0 = lum(tex2D(s0, t0.xy - float2(d.x, 0)).rgb), lx1 = lum(tex2D(s0, t0.xy + float2(d.x, 0)).rgb);
    float ly0 = lum(tex2D(s0, t0.xy - float2(0, d.y)).rgb), ly1 = lum(tex2D(s0, t0.xy + float2(0, d.y)).rgb);
    float l2 = lum(tex2D(s0, t0.xy + d * 2.5).rgb) + lum(tex2D(s0, t0.xy - d * 2.5).rgb)
             + lum(tex2D(s0, t0.xy + float2(d.x, -d.y) * 2.5).rgb) + lum(tex2D(s0, t0.xy + float2(-d.x, d.y) * 2.5).rgb);
    float cav = l - (lx0 + lx1 + ly0 + ly1) * 0.25;           // fine detail
    float cav2 = l - l2 * 0.25;                               // coarser detail (plank gaps, mortar)
    float emb = (lx0 + ly0) - (lx1 + ly1);                    // light from the top-left
    float f = 1 + P.z * (cav * 1.4 + cav2 * 0.8 + emb * 0.45);
    float4 r = base * clamp(f, 0.55, 1.45) * (Q.x > 0 ? cubicLM(t1.xy) : tex2D(s1, t1.xy));
    r.a = v0.a;
    return r;
}
