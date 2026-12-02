// Ambient occlusion 3/3: the blurred occlusion, multiplied into the frame (blend ZERO / SRCCOLOR).
sampler sA : register(s0);
float4 main(float2 uv : TEXCOORD0) : COLOR
{
    float a = tex2D(sA, uv).r;
    return float4(a.xxx, 1);
}
