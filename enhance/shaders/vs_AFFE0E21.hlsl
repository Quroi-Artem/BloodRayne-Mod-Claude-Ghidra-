// vskelbmp.vs (character skinning + bump diffuse pass), re-implemented 1:1 from the RedRayne source, plus ONE extra
// output: the tangent-space direction to the camera in TEXCOORD2 (for the rim light). Input labels follow the D3D8->9
// wrapper (register n -> usage): v0 POSITION, v1 BLENDWEIGHT, v2 BLENDINDICES, v3 NORMAL (= 4 bone-local positions),
// v4 PSIZE (weights), v5 COLOR0 (normal), v6 COLOR1 (bone indices), v7 TEXCOORD0 (uv), v8 TEXCOORD1 (tangent),
// v9 TEXCOORD2 (binormal).
float4 c[96] : register(c0);
struct VSIN { float4 p0 : POSITION0; float4 p1 : BLENDWEIGHT; float4 p2 : BLENDINDICES; float4 p3 : NORMAL;
              float4 w : PSIZE; float4 n : COLOR0; float4 idx : COLOR1; float4 uv : TEXCOORD0; float4 tg : TEXCOORD1; float4 bn : TEXCOORD2; };
struct VSOUT { float4 pos : POSITION; float fog : FOG; float4 t0 : TEXCOORD0; float4 t1 : TEXCOORD1; float4 t2 : TEXCOORD2; float4 d0 : COLOR0; float4 d1 : COLOR1; };
float3 xf4(float4 v, int i) { return float3(dot(v, c[i]), dot(v, c[i + 1]), dot(v, c[i + 2])); }
float3 xf3(float3 v, int i) { return float3(dot(v, c[i].xyz), dot(v, c[i + 1].xyz), dot(v, c[i + 2].xyz)); }
VSOUT main(VSIN I)
{
    VSOUT O;
    int4 b = (int4)(I.idx + 0.5);
    float3 P = xf4(I.p0, b.x) * I.w.x + xf4(I.p1, b.y) * I.w.y + xf4(I.p2, b.z) * I.w.z + xf4(I.p3, b.w) * I.w.w;
    float3 Nn = xf3(I.n.xyz, b.x) * I.w.x + xf3(I.n.xyz, b.y) * I.w.y + xf3(I.n.xyz, b.z) * I.w.z + xf3(I.n.xyz, b.w) * I.w.w;
    float3 T = xf3(I.tg.xyz, b.x) * I.w.x + xf3(I.tg.xyz, b.y) * I.w.y + xf3(I.tg.xyz, b.z) * I.w.z + xf3(I.tg.xyz, b.w) * I.w.w;
    float3 B = xf3(I.bn.xyz, b.x) * I.w.x + xf3(I.bn.xyz, b.y) * I.w.y + xf3(I.bn.xyz, b.z) * I.w.z + xf3(I.bn.xyz, b.w) * I.w.w;
    float4 p = float4(P, c[5].y);
    O.pos = float4(dot(p, c[0]), dot(p, c[1]), dot(p, c[2]), dot(p, c[3]));
    float z = (dot(I.p0, c[2]) - c[6].x) * c[6].y;
    O.fog = c[5].y - clamp(z, c[5].x, c[5].y);
    O.t0 = I.uv; O.t1 = I.uv;
    Nn = normalize(Nn); T = normalize(T); B = normalize(B);
    float3 X = normalize(cross(T, B));
    float s = (dot(Nn, X) >= c[5].x) ? 1.0 : -1.0;
    float3 L = float3(dot(c[4].xyz, T), dot(c[4].xyz, B), dot(c[4].xyz, X) * s);
    O.d0 = float4(L * c[5].z + c[5].z, c[5].w);
    float3 r2 = max(float3(c[5].x, dot(Nn, c[20].xyz), dot(Nn, c[22].xyz)), c[24].xyz);
    O.d1 = float4(dot(r2, c[8].xyz), dot(r2, c[21].xyz), dot(r2, c[23].xyz), c[5].w);
    float3 V = c[9].xyz - P;                                   // camera position c9 (same as vskelspc)
    O.t2 = float4(dot(V, T), dot(V, B), dot(V, X) * s, 0);
    return O;
}
