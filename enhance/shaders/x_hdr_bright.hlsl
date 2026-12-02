// HDR bloom 1/3: bright pass + 4x downsample. c0.x = threshold, c1.xy = source texel size
sampler s0 : register(s0); float4 P : register(c0); float4 T : register(c1);
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float3 c = (tex2D(s0, uv + T.xy * float2(-1, -1)).rgb + tex2D(s0, uv + T.xy * float2(1, -1)).rgb
              + tex2D(s0, uv + T.xy * float2(-1, 1)).rgb + tex2D(s0, uv + T.xy * float2(1, 1)).rgb) * 0.25;
    float l = max(c.r, max(c.g, c.b));
    float k = saturate((l - P.x) / (1 - P.x));
    return float4(c * k * k, 1);
}
