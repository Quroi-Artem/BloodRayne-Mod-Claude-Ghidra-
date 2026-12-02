// Variants of the small 2002 pixel shaders, compiled with fxc /D:
//   ORIG_<hash>   which original formula to reproduce
//   MODE_SOFT     stages flagged in F.zw are the (upscaled) character shadow textures -> soft PCF sampling
//   MODE_WATER    stages flagged in F.zw are the water reflection texture -> rippled, Fresnel-weighted reflection
//   MODE_DETAIL   stage 0 is a world colour texture -> micro relief (cavities darker, edges lighter)
// ps 1.1 'tex' with D3DTTFF_PROJECTED divided by w; ps 2.x shaders must do that themselves: F.xy = projected flags.
sampler s0 : register(s0); sampler s1 : register(s1);
float4 P : register(c20); // x = texel size, y = radius (texels) / ripple strength, z = time, w = strength
float4 F : register(c21); // x,y = stage 0/1 projected, z,w = stage 0/1 is the special texture

struct PSIN { float4 t0 : TEXCOORD0; float4 t1 : TEXCOORD1; float4 v0 : COLOR0;
#ifdef MODE_WATER
    float4 t4 : TEXCOORD4;
#endif
};

float2 uvOf(float4 t, float pr) { return t.xy / lerp(1, t.w, pr); }

#ifdef MODE_SOFT
static const float2 disk[12] = { float2(-0.326, -0.406), float2(-0.840, -0.074), float2(-0.696, 0.457), float2(-0.203, 0.621),
    float2(0.962, -0.195), float2(0.473, -0.480), float2(0.519, 0.767), float2(0.185, -0.893), float2(0.507, 0.064),
    float2(0.896, 0.412), float2(-0.322, -0.933), float2(-0.792, -0.598) };
float4 special(sampler s, float2 uv, PSIN I)
{
    float4 a = tex2D(s, uv) * 0.25;
    float r = P.x * P.y;
    for (int i = 0; i < 12; i++) a += tex2D(s, uv + disk[i] * r) * (0.75 / 12);
    return a;
}
#elif defined(MODE_WATER)
static float2 g_ripple;
float4 special(sampler s, float2 uv, PSIN I)
{
    return tex2D(s, uv + g_ripple * P.y);
}
#else
float4 special(sampler s, float2 uv, PSIN I) { return tex2D(s, uv); }
#endif

float4 stage(sampler s, float4 t, float pr, float sp, PSIN I)
{
    float2 uv = uvOf(t, pr);
#if defined(MODE_SOFT) || defined(MODE_WATER)
#ifdef MODE_SOFT
    return sp > 0.5 ? saturate(special(s, uv, I) * P.w) : tex2D(s, uv);   // P.w = shadow strength (the engine draws silhouettes at ~10%)
#else
    return sp > 0.5 ? special(s, uv, I) : tex2D(s, uv);
#endif
#else
    return tex2D(s, uv);
#endif
}

float4 main(PSIN I) : COLOR
{
#ifdef MODE_WATER
    // world-anchored ripples: a few travelling waves, gradient -> reflection offset
    float2 q = I.t4.xz * 0.35;
    float tm = P.z;
    float2 d1 = float2(0.8, 0.6), d2 = float2(-0.45, 0.89), d3 = float2(0.2, -0.98), d4 = float2(-0.95, -0.3);
    float2 g = d1 * cos(dot(q, d1) * 1.0 + tm * 1.1) * 0.5 + d2 * cos(dot(q, d2) * 1.7 + tm * 1.6) * 0.3
             + d3 * cos(dot(q, d3) * 2.9 + tm * 2.3) * 0.15 + d4 * cos(dot(q, d4) * 4.3 + tm * 3.1) * 0.08;
    g_ripple = g * 0.012;
#endif
#ifdef ORIG_DCF4E36B
    clip(I.t1.xyz);
#endif
    float4 a0 = stage(s0, I.t0, F.x, F.z, I);
#if defined(ORIG_D4B5C60F)
    float4 a1 = stage(s1, I.t1, F.y, F.w, I);
    float4 r = a0 * a1; r.a = I.v0.a;
#else
    float4 r = a0 * I.v0;
#endif
#ifdef MODE_WATER
    // sky sparkle on wave crests + slightly deeper colour in troughs
    float crest = saturate(dot(g, float2(0.6, 0.8)) * 1.5);
    r.rgb = r.rgb * (0.9 + 0.25 * crest) + crest * crest * 0.06 * P.w;
#endif
    return r;
}
