// Shared helpers. Inputs match the 2002 ps.1.1 shaders exactly: t0..t3 = texture stages 0..3 (sampled with
// texcoord n), v0/v1 = interpolated vertex colours (v0.rgb carries the light / half vector as 0..1), c0/c1 constants.
sampler s0 : register(s0); sampler s1 : register(s1); sampler s2 : register(s2); sampler s3 : register(s3);
float4 c0 : register(c0); float4 c1 : register(c1);
// _bx2 + per-pixel renormalisation (the original used the vector as interpolated: shorter in polygon middles)
float3 unpackN(float3 v) { float3 n = v * 2 - 1; return n * rsqrt(max(dot(n, n), 1e-4)); }
