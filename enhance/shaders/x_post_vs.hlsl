// Full-screen quad for the vs_3_0 / ps_3_0 post effects. Input is already in clip space; c0.xy = half-pixel shift
// (-1/W, 1/H) so texel centres line up with pixel centres (Direct3D 9 rule).
float4 H : register(c0);
struct O { float4 p : POSITION; float2 uv : TEXCOORD0; };
O main(float4 p : POSITION, float2 uv : TEXCOORD0) { O o; o.p = float4(p.xy + H.xy, 0, 1); o.uv = uv; return o; }
