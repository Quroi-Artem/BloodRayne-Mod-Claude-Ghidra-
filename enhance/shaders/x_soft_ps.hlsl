// Soft fog / light-shaft sheets 2/2 (replaces ps 1E745F38 = texture * vertex colour for those draws): the sheet fades out
// where it meets walls, floor and ceiling (instead of a hard cut line) and when the camera gets close to it (no sudden
// grey wall when walking through a fog bank). The depth test is done here (depth buffer bound as texture s3), so
// hidden parts get alpha 0. c20 = (m33, m43, fade distance, near fade distance)
sampler s0 : register(s0); sampler sD : register(s3);
float4 C : register(c20);
float4 main(float4 t0 : TEXCOORD0, float4 t1 : TEXCOORD1, float4 v0 : COLOR0) : COLOR
{
    float4 c = tex2D(s0, t0.xy) * v0;
    float zf = t1.w;
    float zs = C.y / (tex2D(sD, t1.xy / zf).r - C.x);
    float soft = saturate((zs - zf) / C.z) * saturate((zf - 1.5) / C.w);
    c.a *= soft;
    return c;
}
