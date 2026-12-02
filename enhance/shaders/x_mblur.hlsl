// Camera motion blur (engine-side, ps_3_0, before the HUD). Every pixel's world position is rebuilt from the depth
// buffer and the current camera, projected with last frame's camera -> screen velocity; the frame copy is sampled
// along it. Near the camera (Rayne, who moves with the camera) the blur fades out so she stays sharp, and samples that
// land on near objects are skipped so she does not smear over the background.
// s0 = frame copy (linear), s1 = depth (INTZ, point)
// c0 = fx, fy, m33, m43   c1/c2/c3 = camera right/up/forward   c4 = camera position - last position
// c5/c6/c7 = last right/up/forward   c8 = (last fx, last fy, velocity scale, max length uv)   c9 = (near start, near range)
sampler sC : register(s0); sampler sD : register(s1);
float4 C0 : register(c0); float4 R : register(c1); float4 U : register(c2); float4 F : register(c3); float4 DP : register(c4);
float4 PR : register(c5); float4 PU : register(c6); float4 PF : register(c7); float4 C8 : register(c8); float4 C9 : register(c9);
float lz(float2 uv) { return C0.w / (tex2Dlod(sD, float4(uv, 0, 0)).r - C0.z); }
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float3 c = tex2Dlod(sC, float4(uv, 0, 0)).rgb;
    float z = lz(uv);
    float xv = (uv.x * 2 - 1) * z / C0.x, yv = (1 - uv.y * 2) * z / C0.y;
    float3 w = R.xyz * xv + U.xyz * yv + F.xyz * z + DP.xyz;      // relative to last frame's camera position
    float pz = dot(w, PF.xyz);
    if (pz <= 0.1) return float4(c, 1);
    float2 puv = float2(dot(w, PR.xyz) * C8.x / pz * 0.5 + 0.5, 0.5 - dot(w, PU.xyz) * C8.y / pz * 0.5);
    float2 v = (uv - puv) * C8.z;
    float len = length(v);
    v *= C8.w / (len + C8.w);                                     // soft cap: slow moves ~unchanged, fast moves level off
    v *= saturate((z - C9.x) / C9.y);
    if (dot(v, v) < 1e-8) return float4(c, 1);
    float3 s = c; float n = 1;
    [unroll] for (int i = 0; i < 12; i++)
    {
        float t = (i + 0.5) / 12 - 0.5;
        float2 u = uv + v * t;
        float wt = saturate((lz(u) - C9.x) / C9.y);
        s += tex2Dlod(sC, float4(u, 0, 0)).rgb * wt; n += wt;
    }
    return float4(s / n, 1);
}
