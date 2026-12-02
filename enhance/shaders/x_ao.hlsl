// Ambient occlusion 1/3 (engine-side, ps_3_0, half resolution): soft contact shadows from the game's depth buffer.
// View-space positions come from the depth (INTZ) and the projection rebuilt from the game's vertex shader constants;
// normals are rebuilt from neighbouring depths (the side with the smaller step, so edges stay clean). 12 samples on a
// rotated spiral inside a world-space radius; occlusion = how much nearby geometry rises above the surface's tangent
// plane, falling off with distance. Fades out with view distance so fogged areas are left alone.
sampler sD : register(s0);
float4 C0 : register(c0); // fx, fy, m33, m43   (ndc = f * view / z, depth = m33 + m43 / z)
float4 C1 : register(c1); // 1/W, 1/H (full resolution), radius (game units), strength
float4 C2 : register(c2); // fade start, fade end (view distance), max radius (fraction of screen height), -
float3 viewPos(float2 uv)
{
    float d = tex2Dlod(sD, float4(uv, 0, 0)).r;
    float z = C0.w / (d - C0.z);
    return float3((uv.x * 2 - 1) * z / C0.x, (1 - uv.y * 2) * z / C0.y, z);
}
float4 main(float2 uv : TEXCOORD0, float2 sp : VPOS) : COLOR
{
    float d = tex2Dlod(sD, float4(uv, 0, 0)).r;
    if (d >= 0.99999) return 1;
    float3 P = viewPos(uv);
    if (P.z <= 0.05 || P.z > C2.y) return 1;
    float3 pr = viewPos(uv + float2(C1.x, 0)) - P, pl = P - viewPos(uv - float2(C1.x, 0));
    float3 pd = viewPos(uv + float2(0, C1.y)) - P, pu = P - viewPos(uv - float2(0, C1.y));
    float3 dx = abs(pr.z) < abs(pl.z) ? pr : pl, dy = abs(pd.z) < abs(pu.z) ? pd : pu;
    float3 N = normalize(cross(dx, dy));
    if (dot(N, P) > 0) N = -N;
    float2 r = C0.xy * (C1.z / P.z) * 0.5;                 // radius in uv
    r *= min(1, C2.z / r.y);                               // not larger than maxRadius of the screen height
    if (r.y < C1.y * 3) return 1;                          // smaller than ~3 pixels: nothing to find
    float noise = frac(52.9829189 * frac(dot(sp, float2(0.06711056, 0.00583715))));
    float occ = 0, R2 = C1.z * C1.z, bias = 0.002 * P.z;
    [unroll] for (int i = 0; i < 12; i++)
    {
        float t = (i + 0.25 + 0.5 * noise) / 12;
        float a = i * 2.39996 + noise * 6.2832;
        float3 v = viewPos(uv + float2(cos(a), sin(a)) * r * t) - P;
        float vv = dot(v, v);
        occ += saturate((dot(v, N) - bias) * rsqrt(vv + 1e-4) - 0.06) * saturate(1 - vv / R2);
    }
    float ao = 1 - saturate(occ / 12 * 1.6 * C1.w);
    ao = max(ao, 0.25);
    ao = lerp(ao, 1, saturate((P.z - C2.x) / (C2.y - C2.x)));
    return float4(ao.xxx, 1);
}
