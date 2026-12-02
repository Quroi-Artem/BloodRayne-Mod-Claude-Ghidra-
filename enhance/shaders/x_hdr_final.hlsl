// HDR look 3/3 (engine-side, no ReShade): scene + bloom, soft highlight shoulder (lamps, fire and moon roll off
// instead of clipping), gentle filmic contrast and a touch of saturation.
// Plus blood rage vision (was ReShade BR_Remaster.fx): world drained to blood red (reds stay vivid), heartbeat-pulsing
// red vignette, slight colour split toward the edges.
// c0 = (bloom, contrast, saturation, exposure)   c1 = (rage 0..1, heartbeat 0..1, aspect, 1 = HDR look on)
sampler s0 : register(s0); sampler s1 : register(s1); float4 P : register(c0); float4 R : register(c1);
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float3 c = tex2D(s0, uv).rgb;
    float2 cv = uv - 0.5;
    float r2 = dot(cv * float2(R.z, 1), cv * float2(R.z, 1));
    float2 off = cv * (0.004 + 0.004 * R.y) * R.x;
    c = lerp(c, float3(tex2D(s0, uv + off).r, c.g, tex2D(s0, uv - off).b), R.x);
    c = c * P.w + tex2D(s1, uv).rgb * P.x;
    float3 hi = 0.8 + 0.2 * (1 - exp(-(c - 0.8) * 5));
    c = (c > 0.8 && R.w > 0.5) ? hi : c;
    c = saturate(c);
    float3 sc = c * c * (3 - 2 * c);
    c = lerp(c, sc, P.y);
    float l = dot(c, float3(0.2126, 0.7152, 0.0722));
    c = lerp(l.xxx, c, P.z);
    // blood rage
    float lr = dot(c, float3(0.299, 0.587, 0.114));
    float redness = saturate((c.r - max(c.g, c.b)) * 3);
    float3 graded = lerp(float3(lr * 1.25, lr * 0.35, lr * 0.3), c * float3(1.25, 0.8, 0.8), redness);
    graded = pow(saturate(graded) + 1e-5, 1.15) * 1.08;
    c = lerp(c, graded, R.x * 0.85);
    float vig = saturate(r2 * (1.4 + R.y * 0.8));
    c = lerp(c, c * float3(0.55, 0.05, 0.05), vig * R.x);
    c += float3(0.12, 0, 0) * R.y * vig * R.x;
    return float4(saturate(c), 1);
}
