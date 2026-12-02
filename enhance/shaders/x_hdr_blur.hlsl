// HDR bloom 2/3: separable 9-tap Gaussian, c0.xy = step (one texel along the blur axis)
sampler s0 : register(s0); float4 P : register(c0);
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float3 c = tex2D(s0, uv).rgb * 0.2270;
    c += (tex2D(s0, uv + P.xy * 1.385).rgb + tex2D(s0, uv - P.xy * 1.385).rgb) * 0.3162;
    c += (tex2D(s0, uv + P.xy * 3.231).rgb + tex2D(s0, uv - P.xy * 3.231).rgb) * 0.0703;
    return float4(c, 1);
}
