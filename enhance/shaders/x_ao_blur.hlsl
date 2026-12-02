// Ambient occlusion 2/3: 9-tap depth-aware blur (run horizontally, then vertically) so the occlusion is smooth but does
// not bleed across silhouettes. s0 = occlusion (half res), s1 = depth (INTZ). c0.xy = step (uv), c1 = fx, fy, m33, m43
sampler sA : register(s0); sampler sD : register(s1);
float4 C0 : register(c0); float4 C1 : register(c1);
float lz(float2 uv) { return C1.w / (tex2Dlod(sD, float4(uv, 0, 0)).r - C1.z); }
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float z0 = lz(uv), s = 0, w = 0, tol = 0.04 * z0 + 0.05;
    [unroll] for (int i = -4; i <= 4; i++)
    {
        float2 u = uv + C0.xy * i;
        float wt = exp(-i * i / 10.0) * saturate(1 - abs(lz(u) - z0) / tol);
        s += tex2Dlod(sA, float4(u, 0, 0)).r * wt; w += wt;
    }
    return float4((s / max(w, 1e-4)).xxx, 1);
}
