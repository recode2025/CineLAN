#include <metal_stdlib>
using namespace metal;

struct SkinBeautyUniforms {
  float whitening;  // 0.0 .. 1.0
  float smoothing;  // 0.0 .. 1.0
  float warmth;     // -1.0 .. 1.0
};

static inline float computeSkinMask(float3 rgb) {
  float cb = -0.168736f * rgb.r - 0.331264f * rgb.g + 0.500000f * rgb.b + 0.5f;
  float cr =  0.500000f * rgb.r - 0.418688f * rgb.g - 0.081312f * rgb.b + 0.5f;
  float cbMask = smoothstep(0.28f, 0.34f, cb) * (1.0f - smoothstep(0.47f, 0.53f, cb));
  float crMask = smoothstep(0.51f, 0.56f, cr) * (1.0f - smoothstep(0.66f, 0.72f, cr));
  return clamp(cbMask * crMask, 0.0f, 1.0f);
}

/// Real-time Apple Metal compute kernel for skin whitening & bilateral smoothing (<1.5ms @ 1080p).
kernel void skinBeautyKernel(
  texture2d<float, access::read> inTex [[texture(0)]],
  texture2d<float, access::write> outTex [[texture(1)]],
  constant SkinBeautyUniforms& u [[buffer(0)]],
  uint2 gid [[thread_position_in_grid]]
) {
  if (gid.x >= outTex.get_width() || gid.y >= outTex.get_height()) {
    return;
  }

  float4 center = inTex.read(gid);
  float3 color = center.rgb;
  float mask = computeSkinMask(color);

  if (u.smoothing > 0.001f && mask > 0.01f) {
    const int2 offsets[8] = {
      int2(-2, 0), int2(2, 0), int2(0, -2), int2(0, 2),
      int2(-1, -1), int2(1, -1), int2(-1, 1), int2(1, 1)
    };
    float3 sum = color * 0.28f;
    float wSum = 0.28f;
    uint maxX = inTex.get_width() - 1;
    uint maxY = inTex.get_height() - 1;

    for (int i = 0; i < 8; ++i) {
      uint2 coord = uint2(
        clamp(int(gid.x) + offsets[i].x, 0, int(maxX)),
        clamp(int(gid.y) + offsets[i].y, 0, int(maxY))
      );
      float3 s = inTex.read(coord).rgb;
      float d = length(s - color);
      float w = exp(-(d * d) / 0.018f);
      sum += s * w;
      wSum += w;
    }
    color = mix(color, sum / wSum, u.smoothing * mask * 0.75f);
  }

  if (u.whitening > 0.001f && mask > 0.01f) {
    float w = u.whitening * mask * 0.48f;
    float3 lifted = pow(max(color, float3(0.0001f)), float3(1.0f - w * 0.55f));
    lifted = mix(lifted, float3(1.0f), w * 0.14f);
    color = mix(color, lifted, mask);
  }

  if (fabs(u.warmth) > 0.001f && mask > 0.01f) {
    color.r = clamp(color.r + u.warmth * 0.06f * mask, 0.0f, 1.0f);
    color.b = clamp(color.b - u.warmth * 0.06f * mask, 0.0f, 1.0f);
  }

  outTex.write(float4(clamp(color, 0.0f, 1.0f), center.a), gid);
}
