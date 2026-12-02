// Anti-aliasing (engine-side, ps_3_0, before the HUD): FXAA-style. Finds the local edge direction from luma, walks
// along the edge in both directions to its ends, and re-samples the pixel shifted across the edge by how far it is from
// the nearer end; plus a sub-pixel blend for single-pixel detail (thin rails, bars, blades, hair cards).
// s0 = frame copy (linear). c0 = (1/W, 1/H, sub-pixel amount 0..1, edge threshold)
sampler sC : register(s0);
float4 R : register(c0);
float lum(float2 uv) { return dot(tex2Dlod(sC, float4(uv, 0, 0)).rgb, float3(0.299, 0.587, 0.114)); }
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float3 rgbM = tex2Dlod(sC, float4(uv, 0, 0)).rgb;
    float lM = dot(rgbM, float3(0.299, 0.587, 0.114));
    float lN = lum(uv + float2(0, -R.y)), lS = lum(uv + float2(0, R.y)), lW = lum(uv + float2(-R.x, 0)), lE = lum(uv + float2(R.x, 0));
    float lMin = min(lM, min(min(lN, lS), min(lW, lE))), lMax = max(lM, max(max(lN, lS), max(lW, lE)));
    float range = lMax - lMin;
    if (range < max(0.0312, lMax * R.w)) return float4(rgbM, 1);
    float lNW = lum(uv + float2(-R.x, -R.y)), lNE = lum(uv + float2(R.x, -R.y)), lSW = lum(uv + float2(-R.x, R.y)), lSE = lum(uv + float2(R.x, R.y));
    float edgeH = abs(-2 * lW + lNW + lSW) + 2 * abs(-2 * lM + lN + lS) + abs(-2 * lE + lNE + lSE);
    float edgeV = abs(-2 * lN + lNW + lNE) + 2 * abs(-2 * lM + lW + lE) + abs(-2 * lS + lSW + lSE);
    bool horz = edgeH >= edgeV;
    float l1 = horz ? lN : lW, l2 = horz ? lS : lE;
    float g1 = abs(l1 - lM), g2 = abs(l2 - lM);
    bool is1 = g1 >= g2;
    float gScaled = 0.25 * max(g1, g2);
    float stepLen = horz ? R.y : R.x; if (is1) stepLen = -stepLen;
    float lLocal = 0.5 * (lM + (is1 ? l1 : l2));
    float2 cur = uv; if (horz) cur.y += stepLen * 0.5; else cur.x += stepLen * 0.5;
    float2 off = horz ? float2(R.x, 0) : float2(0, R.y);
    float2 u1 = cur - off, u2 = cur + off;
    float e1 = lum(u1) - lLocal, e2 = lum(u2) - lLocal;
    bool d1 = abs(e1) >= gScaled, d2 = abs(e2) >= gScaled;
    const float Q[8] = { 1, 1, 1, 1.5, 2, 2, 4, 8 };
    [unroll] for (int i = 0; i < 8; i++)
    {
        if (!d1) { u1 -= off * Q[i]; e1 = lum(u1) - lLocal; d1 = abs(e1) >= gScaled; }
        if (!d2) { u2 += off * Q[i]; e2 = lum(u2) - lLocal; d2 = abs(e2) >= gScaled; }
    }
    float dist1 = horz ? uv.x - u1.x : uv.y - u1.y, dist2 = horz ? u2.x - uv.x : u2.y - uv.y;
    bool closer1 = dist1 < dist2;
    float dmin = min(dist1, dist2), len = dist1 + dist2;
    float pixOff = -dmin / max(len, 1e-6) + 0.5;
    bool centreSmaller = lM < lLocal;
    bool correct = ((closer1 ? e1 : e2) < 0) != centreSmaller;
    float finalOff = correct ? pixOff : 0;
    float lAvg = (2 * (lN + lS + lW + lE) + lNW + lNE + lSW + lSE) / 12;
    float s1 = saturate(abs(lAvg - lM) / range);
    float s2 = (-2 * s1 + 3) * s1 * s1;
    finalOff = max(finalOff, s2 * s2 * R.z);
    float2 fuv = uv; if (horz) fuv.y += finalOff * stepLen; else fuv.x += finalOff * stepLen;
    return float4(tex2Dlod(sC, float4(fuv, 0, 0)).rgb, 1);
}
