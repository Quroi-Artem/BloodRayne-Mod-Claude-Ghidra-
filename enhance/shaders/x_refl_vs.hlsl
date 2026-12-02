// Specular pass of rigid bump-mapped geometry (props / statics), re-implemented 1:1 from the 2002 shaders
//   AF192D65 (directional light c4)  and  E00A3091 (point light c25, compile with /DPOINT)
// plus two extra outputs for environment reflections: TEXCOORD2 = view vector, TEXCOORD3 = world up, both in the
// same tangent space as the half vector in COLOR0. Input labels follow the D3D8->9 wrapper (v1 tangent, v2 binormal).
float4 c[32] : register(c0);
struct VSIN { float4 p : POSITION0; float4 tg : BLENDWEIGHT; float4 bn : BLENDINDICES; float4 n : NORMAL; float4 ps : PSIZE; float4 uv : TEXCOORD0; float4 uv1 : TEXCOORD1; };
struct VSOUT { float4 pos : POSITION; float fog : FOG; float4 t0 : TEXCOORD0; float4 t1 : TEXCOORD1; float4 t2 : TEXCOORD2; float4 t3 : TEXCOORD3; float4 d0 : COLOR0; float4 d1 : COLOR1; };
VSOUT main(VSIN I)
{
    VSOUT O;
    O.pos = float4(dot(I.p, c[0]), dot(I.p, c[1]), dot(I.p, c[2]), dot(I.p, c[3]));
    O.t0 = I.uv; O.t1 = I.uv;
    float3 X = normalize(cross(I.tg.xyz, I.bn.xyz));
    float3 V = normalize(c[9].xyz - I.p.xyz);
#ifdef POINT
    float3 Ld = normalize(c[25].xyz - I.p.xyz);
    float3 H = normalize(Ld + V);
#else
    float3 H = normalize(c[4].xyz + V);
#endif
    float s = (dot(I.n.xyz, X) >= c[5].x) ? 1.0 : -1.0;
    float3 Ht = float3(dot(H, I.tg.xyz), dot(H, I.bn.xyz), dot(H, X) * s);
    float z = clamp((dot(I.p, c[2]) - c[6].x) * c[6].y, c[5].x, c[5].y);
    O.d0 = float4(Ht * c[5].z + c[5].z, (c[5].y - z) * c[5].w);
    O.fog = c[5].y;
#ifdef POINT
    float dist = length(c[25].xyz - I.p.xyz);
    float3 att = max(c[5].y - dist / c[25].w, c[24].xyz);
    O.d1 = float4(att * c[26].xyz, c[0].w);
#else
    O.d1 = float4(c[8].x, c[21].x, c[23].x, c[5].y);
#endif
    float3 Vu = c[9].xyz - I.p.xyz;
    O.t2 = float4(dot(Vu, I.tg.xyz), dot(Vu, I.bn.xyz), dot(Vu, X) * s, 0);
    O.t3 = float4(I.tg.y, I.bn.y, X.y * s, 0);           // object/world up (0,1,0) in tangent space
    return O;
}
